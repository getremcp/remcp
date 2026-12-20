"""Opt-in Linux H.264 encoder for already-authorized SDR frames.

No capture, device discovery RPC, peer replacement or permission acquisition.
The owning capture bridge closes this scope before acknowledging Stop.
"""
from collections import deque
from fractions import Fraction
import io
import logging
import os
import re
import sys
import threading
import time

TB = Fraction(1, 90000)
WIDTH, HEIGHT = 1920, 1080
MAX_AU = 1024 * 1024
LOGGER = logging.getLogger("remcp.webrtc.encoder")
FLAG = "REMCP_WEBRTC_VAAPI"


class HardwareUnavailable(RuntimeError):
    """Expected encoder failure, not a capture/authorization failure."""


def create_scope(profile, source, active, environ=None, platform=None):
    if ((sys.platform if platform is None else platform) != "linux"
            or source != "portal" or profile != "ultra"
            or (os.environ if environ is None else environ).get(FLAG) != "1"):
        return None
    return EncoderScope(active)


def nal_units(data):
    if (type(data) is not bytes or not 4 < len(data) <= MAX_AU
            or not data.startswith((b"\x00\x00\x01", b"\x00\x00\x00\x01"))):
        raise HardwareUnavailable("invalid_access_unit")
    units = [n for n in re.split(rb"\x00\x00(?:\x00)?\x01", data) if n]
    if not any(1 <= (n[0] & 31) <= 5 for n in units):
        raise HardwareUnavailable("missing_slice")
    return units


def check_sps(units):
    for nal in units:
        if nal[0] & 31 == 7:
            if len(nal) < 4 or nal[1] != 66 or not nal[2] & 0x40 or nal[3] != 42:
                raise HardwareUnavailable("unexpected_h264_profile_level")


class ColourMetadata:
    """Rewrite only SPS-bearing units of a known limited-range BT.709 source."""
    def __init__(self):
        self.filter = None
        self.admitted = False

    def rewrite(self, data, pts, keyframe):
        import av
        units = nal_units(data)
        types = {n[0] & 31 for n in units}
        if (keyframe or not self.admitted) and not {5, 7, 8} <= types:
            raise HardwareUnavailable("missing_idr_headers")
        if 7 not in types:
            return units
        check_sps(units)
        try:
            if self.filter is None:
                with av.open(io.BytesIO(data), format="h264") as container:
                    self.filter = av.BitStreamFilterContext(
                        "h264_metadata=video_full_range_flag=0:colour_primaries=1:"
                        "transfer_characteristics=1:matrix_coefficients=1",
                        container.streams.video[0])
            packet = av.Packet(data)
            packet.pts = packet.dts = pts
            packet.time_base = TB
            filtered = self.filter.filter(packet)
        except (av.error.FFmpegError, ValueError, IndexError) as error:
            raise HardwareUnavailable("metadata_filter_failed") from error
        if len(filtered) != 1 or filtered[0].pts != pts or filtered[0].dts != pts:
            raise HardwareUnavailable("metadata_timestamp_changed")
        result = nal_units(bytes(filtered[0]))
        check_sps(result)
        if ({n[0] & 31 for n in result} != types
                or [n for n in units if n[0] & 31 != 7]
                != [n for n in result if n[0] & 31 != 7]):
            raise HardwareUnavailable("non_sps_payload_changed")
        self.admitted = True
        return result


def known_sdr(frame):
    return (frame.format.name == "yuv420p" and frame.colorspace in (1, 5, 6)
            and (frame.color_range, frame.color_primaries, frame.color_trc) == (1, 1, 1))


def prepare_nv12(frame, reformatter):
    if not known_sdr(frame) or (frame.width, frame.height) != (WIDTH, HEIGHT):
        raise HardwareUnavailable("unsupported_frame")
    return reformatter.reformat(
        frame, format="nv12", src_colorspace="ITU709" if frame.colorspace == 1 else "ITU601",
        dst_colorspace="ITU709", src_color_range="MPEG", dst_color_range="MPEG",
        interpolation="BICUBIC", threads=2)


def pack_nv12(frame):
    if (frame.width, frame.height, frame.format.name) != (WIDTH, HEIGHT, "nv12"):
        raise HardwareUnavailable("unexpected_nv12_format")
    if len(frame.planes) != 2:
        raise HardwareUnavailable("invalid_plane_count")
    parts = []
    for plane, rows in zip(frame.planes, (HEIGHT, HEIGHT // 2)):
        stride = plane.line_size
        data = memoryview(plane)
        if not WIDTH <= stride <= WIDTH + 4096 or len(data) < stride * rows:
            raise HardwareUnavailable("invalid_plane")
        if stride == WIDTH:
            parts.append(data[:stride * rows])
        else:
            parts.extend(data[y * stride:y * stride + WIDTH] for y in range(rows))
    result = b"".join(parts)
    if len(result) != WIDTH * HEIGHT * 3 // 2:
        raise HardwareUnavailable("invalid_frame_size")
    return result


class VaapiEncoder:
    """Synchronous one-input/one-output encoder used by aiortc's executor."""
    def __init__(self):
        try:
            import gi
            gi.require_version("Gst", "1.0")
            gi.require_version("GstVideo", "1.0")
            from gi.repository import Gst, GstVideo, GLib
        except (ImportError, ValueError) as error:
            raise HardwareUnavailable("gstreamer_unavailable") from error
        self.gst, self.video = Gst, GstVideo
        self.pipeline = None
        Gst.init(None)
        if any(Gst.ElementFactory.find(name) is None for name in
               ("appsrc", "vah264enc", "h264parse", "appsink")):
            raise HardwareUnavailable("vaapi_unavailable")
        try:
            self.pipeline = Gst.parse_launch(
                "appsrc name=source is-live=true format=time block=false max-buffers=1 "
                "max-bytes=3110400 caps=video/x-raw,format=NV12,width=1920,height=1080,"
                "framerate=60/1,colorimetry=bt709 ! "
                "vah264enc name=encoder bitrate=2000 rate-control=cbr b-frames=0 key-int-max=30 target-usage=7 ! "
                "h264parse config-interval=-1 ! video/x-h264,profile=constrained-baseline,"
                "level=(string)4.2,stream-format=byte-stream,alignment=au ! "
                "appsink name=sink max-buffers=1 max-bytes=1048576 sync=false wait-on-eos=false")
        except GLib.Error as error:
            raise HardwareUnavailable("pipeline_unavailable") from error
        self.source = self.pipeline.get_by_name("source")
        self.encoder = self.pipeline.get_by_name("encoder")
        self.sink = self.pipeline.get_by_name("sink")
        self.sink.set_property("enable-last-sample", False)
        self.started = False
        self.rate = None
        self.offset = None
        self.colour = ColourMetadata()
        from av.video.reformatter import VideoReformatter
        self.reformatter = VideoReformatter()
        self.count = 0

    def encode(self, frame, force_keyframe, bitrate):
        Gst = self.gst
        if type(bitrate) is not int or not 500000 <= bitrate <= 10000000:
            raise HardwareUnavailable("unsupported_bitrate")
        kbps = bitrate // 1000
        if kbps != self.rate:
            self.encoder.set_property("bitrate", kbps)
            if self.encoder.get_property("bitrate") != kbps:
                raise HardwareUnavailable("bitrate_rejected")
            self.rate = kbps
        if not self.started:
            if self.pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
                raise HardwareUnavailable("pipeline_start_failed")
            self.started = True
        elif force_keyframe:
            event = self.video.video_event_new_upstream_force_key_unit(
                Gst.CLOCK_TIME_NONE, True, self.count)
            if not self.encoder.get_static_pad("src").send_event(event):
                raise HardwareUnavailable("keyframe_rejected")
        pts_ns = (frame.pts * Gst.SECOND + 45000) // 90000
        buffer = Gst.Buffer.new_wrapped(pack_nv12(prepare_nv12(frame, self.reformatter)))
        buffer.pts = pts_ns
        buffer.duration = Gst.SECOND // 60
        if self.source.emit("push-buffer", buffer) != Gst.FlowReturn.OK:
            raise HardwareUnavailable("input_rejected")
        sample = self.sink.emit("try-pull-sample", Gst.SECOND // 4)
        if sample is None:
            raise HardwareUnavailable("sample_deadline")
        b = sample.get_buffer()
        if not 4 < b.get_size() <= MAX_AU or b.pts == Gst.CLOCK_TIME_NONE:
            raise HardwareUnavailable("invalid_sample")
        delta = int(b.pts) - pts_ns
        if self.offset is None:
            self.offset = delta
        elif abs(delta - self.offset) > 1:
            raise HardwareUnavailable("timestamp_mismatch")
        result = self.colour.rewrite(b.extract_dup(0, b.get_size()), frame.pts,
                                     force_keyframe or self.count == 0)
        self.count += 1
        return result

    def close(self):
        if self.pipeline is not None:
            Gst = self.gst
            if self.pipeline.set_state(Gst.State.NULL) == Gst.StateChangeReturn.FAILURE:
                raise RuntimeError("vaapi_cleanup_failed")
            result, state, _ = self.pipeline.get_state(Gst.SECOND)
            if result == Gst.StateChangeReturn.FAILURE or state != Gst.State.NULL:
                raise RuntimeError("vaapi_cleanup_unverified")
            self.pipeline = None


class EncoderScope:
    """One-way, lease-bound backend selection; cleanup failure is fail-closed."""
    # Local encoder latency only, not RTCP or render FPS. A 22ms encode
    # cannot sustain 60Hz even with capture overlapped. Ignore warm-up and
    # isolated spikes; 48 of the last 60 calls must exceed that budget.
    WARMUP_FRAMES = 30
    LATENCY_WINDOW = 60
    SLOW_FRAMES = 48
    SLOW_SECONDS = .022

    def __init__(self, active, factory=VaapiEncoder, *, clock=time.monotonic):
        self.active = active
        self.factory = factory
        self.clock = clock
        self.lock = threading.RLock()
        self.hardware = None
        self.backend = "pending"
        self.fallback_reason = None
        self.closed = False
        self.cleanup_failed = False
        self.last_pts = -1
        self._timed_frames = 0
        self._slow = deque(maxlen=self.LATENCY_WINDOW)

    def _observe_latency(self, elapsed):
        self._timed_frames += 1
        if self._timed_frames <= self.WARMUP_FRAMES:
            return
        self._slow.append(elapsed >= self.SLOW_SECONDS)
        if len(self._slow) == self.LATENCY_WINDOW and sum(self._slow) >= self.SLOW_FRAMES:
            raise HardwareUnavailable("sustained_encode_latency")

    def assert_active(self):
        if self.closed or self.cleanup_failed or not self.active():
            raise RuntimeError("encoder_session_closed")

    def capture_matrix(self, width, height):
        # Only the H.264 wrapper can move this session-local scope out of
        # pending. VP8 and non-opt-in tracks keep their original matrix.
        # This is a read-only conversion hint, never a permission check.
        if ((width, height) == (WIDTH, HEIGHT)
                and self.backend in ("hardware", "software")
                and not self.closed and not self.cleanup_failed and self.active()):
            return "ITU709"
        return "ITU601"

    def _release(self):
        if self.hardware is not None:
            try:
                self.hardware.close()
            except Exception:
                self.cleanup_failed = True
                raise
            self.hardware = None

    def close(self):
        self.closed = True
        self.active = lambda: False
        if not self.lock.acquire(timeout=2):
            self.cleanup_failed = True
            raise RuntimeError("encoder_cleanup_deadline")
        try:
            if self.cleanup_failed:
                raise RuntimeError("encoder_cleanup_failed")
            self._release()
        finally:
            self.lock.release()

    def encode(self, frame, force_keyframe, bitrate):
        with self.lock:
            self.assert_active()
            if (type(frame.pts) is not int or frame.pts <= self.last_pts
                    or frame.time_base != TB):
                raise RuntimeError("invalid_capture_timestamp")
            self.last_pts = frame.pts
            if self.backend == "software":
                return None
            try:
                if (frame.width, frame.height) != (WIDTH, HEIGHT) or not known_sdr(frame):
                    raise HardwareUnavailable("unsupported_frame")
                if self.hardware is None:
                    self.hardware = self.factory()
                started = self.clock()
                result = self.hardware.encode(frame, force_keyframe, bitrate)
                elapsed = self.clock() - started
                self.assert_active()
                self._observe_latency(elapsed)
                if self.backend != "hardware":
                    LOGGER.info("screen_encoder backend=vaapi")
                self.backend = "hardware"
                return result
            except HardwareUnavailable as error:
                self._release()
                self.assert_active()
                self.backend = "software"
                self.fallback_reason = ("sustained_encode_latency"
                                        if str(error) == "sustained_encode_latency"
                                        else "hardware_unavailable")
                self._slow.clear()
                LOGGER.info("screen_encoder backend=software reason=%s", self.fallback_reason)
                return None

    def wrap(self, software):
        scope = self
        class OptionalVaapi(software):
            def _encode_frame(self, frame, force_keyframe):
                from video_profiles import prepare_screen_frame
                # Fence both backends, including CPU fallback, against Stop.
                with scope.lock:
                    scope.assert_active()
                    units = scope.encode(frame, force_keyframe, self.target_bitrate)
                    if units is None:
                        if frame.height >= 720 and known_sdr(frame):
                            from av.video.reformatter import VideoReformatter
                            if self.reformatter is None:
                                self.reformatter = VideoReformatter()
                            frame = prepare_screen_frame(frame, frame.width, frame.height,
                                                         self.reformatter, dst_matrix="ITU709")
                        first = self.codec is None
                        units = list(super()._encode_frame(frame, force_keyframe or first))
                        if first and not {5, 7, 8} <= {n[0] & 31 for n in units}:
                            raise RuntimeError("software_fallback_missing_idr")
                    scope.assert_active()
                yield from units
        return OptionalVaapi
