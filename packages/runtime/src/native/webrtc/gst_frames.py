"""Bounded GStreamer RGB -> PyAV bridge for the isolated WebRTC experiment.

Requires distro gi.repository (Gst 1.0), GStreamer videoconvert/appsink and
PyAV. Supports a synthetic test pattern; a real PipeWire source is accepted
only as an fd and node granted by XDG ScreenCast portal.
"""
import asyncio
import threading
import time
from fractions import Fraction

import gi
gi.require_version("Gst", "1.0")
from gi.repository import Gst
from av import VideoFrame

from video_profiles import VIDEO_PROFILES, CaptureClock, prepare_screen_frame, ScreenQoS
WIDTH, HEIGHT, FPS = VIDEO_PROFILES["balanced"]
FRAME_BYTES = WIDTH * HEIGHT * 3
Gst.init(None)


def _packed_rgb(raw, width, height):
    """Reuse the detached immutable bytes only for an exactly packed frame."""
    row = width * 3
    frame_bytes = row * height
    if len(raw) < frame_bytes or len(raw) > frame_bytes + height * 256:
        raise RuntimeError("Invalid or oversized capture buffer")
    # The caller already copied the mapped buffer before unmapping it.
    # Avoid a second full-frame copy when there is no row or tail padding.
    if len(raw) == frame_bytes:
        return raw
    stride = len(raw) // height
    if stride < row or stride > row + 256:
        raise RuntimeError("Unexpected video stride")
    return b"".join(raw[y * stride:y * stride + row] for y in range(height))


class GstFrameBridge:
    def __init__(self, *, test_pattern=False, fd=None, node_id=None, serial=None,
                 video_profile="balanced", capture_size=None):
        if type(video_profile) is not str or video_profile not in VIDEO_PROFILES:
            raise ValueError("Unsupported bounded capture video profile")
        profile_width, profile_height, self.fps = VIDEO_PROFILES[video_profile]
        if capture_size is None:
            self.width, self.height = profile_width, profile_height
        else:
            if (type(capture_size) is not tuple or len(capture_size) != 2
                    or any(type(value) is not int for value in capture_size)
                    or not 2 <= capture_size[0] <= profile_width
                    or not 2 <= capture_size[1] <= profile_height
                    or capture_size[0] % 2 or capture_size[1] % 2):
                raise ValueError("Invalid bounded capture size")
            self.width, self.height = capture_size
        self.frame_bytes = self.width * self.height * 3
        if test_pattern:
            if fd is not None or node_id is not None or serial is not None:
                raise ValueError("Synthetic source cannot use a portal fd")
            head = "videotestsrc is-live=true pattern=ball"
        else:
            if not isinstance(fd, int) or fd < 0:
                raise ValueError("A portal-granted PipeWire fd is required")
            if not isinstance(node_id, int) or not 0 < node_id < 2**32:
                raise ValueError("A portal-granted PipeWire node ID is required")
            if serial is not None and (not isinstance(serial, int) or not 0 < serial < 2**64):
                raise ValueError("Invalid PipeWire serial")
            head = "pipewiresrc name=consented_capture do-timestamp=true"
        self.pipeline = Gst.parse_launch(
            f"{head} ! queue max-size-buffers=1 leaky=downstream ! "
            "videoconvert ! videoscale name=consent_scale add-borders=true ! videorate ! "
            f"video/x-raw,format=RGB,width={self.width},height={self.height},"
            f"framerate={self.fps}/1 ! "
            "appsink name=frame_sink max-buffers=1 drop=true sync=false")
        self.sink = self.pipeline.get_by_name("frame_sink")
        if self.sink is None:
            raise RuntimeError("GStreamer appsink unavailable")
        self.sink.set_property("enable-last-sample", False)
        self._running = False
        self._capture_lock = threading.Lock()
        self._capture_cleanup_failed = False
        self._last_rgb = None
        self._encoder_scope = None
        self._portal_source = not test_pattern
        if not test_pattern:
            source = self.pipeline.get_by_name("consented_capture")
            source.set_property("fd", fd)
            source.set_property("keepalive-time", 250)
            source.set_property("on-disconnect", 2)
            if serial is not None:
                source.set_property("target-object", str(serial))
            else:
                source.set_property("path", str(node_id))

    def start(self):
        if self._capture_cleanup_failed:
            raise RuntimeError("capture_cleanup_unverified")
        if self._running:
            return
        if self.pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
            self.close()
            raise RuntimeError("GStreamer capture pipeline refused to start")
        self._running = True

    def _sample(self):
        if not self._running:
            raise RuntimeError("Capture is not active")
        # Wayland compositors may emit frames only when a monitor changes.
        # Re-send the last OS-approved pixels at normal WebRTC cadence.
        wait_ns = 10 * Gst.SECOND if self._last_rgb is None else Gst.SECOND // self.fps
        sample = self.sink.emit("try-pull-sample", wait_ns)
        if sample is None:
            message = self.pipeline.get_bus().pop_filtered(
                Gst.MessageType.ERROR | Gst.MessageType.EOS)
            if message and message.type == Gst.MessageType.ERROR:
                error, _debug = message.parse_error()
                raise RuntimeError("GStreamer capture failed: " + str(error))
            if message and message.type == Gst.MessageType.EOS:
                raise RuntimeError("OS capture stream ended")
            if self._last_rgb is None:
                raise RuntimeError("No video frames received from capture source")
        else:
            caps = sample.get_caps().get_structure(0)
            width, height = caps.get_value("width"), caps.get_value("height")
            if (width, height) != (self.width, self.height):
                raise RuntimeError("Unexpected capture frame dimensions")
            buffer = sample.get_buffer()
            mapped, info = buffer.map(Gst.MapFlags.READ)
            if not mapped:
                raise RuntimeError("Cannot map frame")
            try:
                raw = bytes(info.data)
            finally:
                buffer.unmap(info)
            self._last_rgb = _packed_rgb(raw, self.width, self.height)
        frame = VideoFrame(self.width, self.height, format="rgb24")
        plane = frame.planes[0]
        if plane.line_size == self.width * 3:
            plane.update(self._last_rgb)
        else:
            packed = bytearray(plane.buffer_size)
            for y in range(self.height):
                packed[y * plane.line_size:y * plane.line_size + self.width * 3] = (
                    self._last_rgb[y * self.width * 3:(y + 1) * self.width * 3])
            plane.update(bytes(packed))
        return frame

    def _get_frame_sync(self):
        with self._capture_lock:
            frame = self._sample()
            if not self._running:
                raise RuntimeError("Capture is not active")
            return frame

    async def get_frame(self):
        return await asyncio.to_thread(self._get_frame_sync)

    def hardware_encoder_scope(self, profile, active):
        from vaapi_encoder import create_scope
        if self._encoder_scope is not None:
            raise RuntimeError("encoder_scope_already_bound")
        self._encoder_scope = create_scope(profile, "portal" if self._portal_source else "synthetic",
                                           lambda: self._running and active())
        return self._encoder_scope

    def capture_matrix(self, width, height):
        if self._encoder_scope is not None and (self.width, self.height) == (width, height):
            return self._encoder_scope.capture_matrix(width, height)
        return "ITU601"

    def close(self):
        # Revoke first, shut down the pipeline to wake any blocked sample,
        # then fence the single capture/conversion worker before Stop succeeds.
        self._running = False
        try:
            try:
                if self._encoder_scope is not None:
                    self._encoder_scope.close()
            finally:
                if self.pipeline.set_state(Gst.State.NULL) == Gst.StateChangeReturn.FAILURE:
                    raise RuntimeError("capture_cleanup_failed")
                result, state, _ = self.pipeline.get_state(Gst.SECOND)
                if result == Gst.StateChangeReturn.FAILURE or state != Gst.State.NULL:
                    raise RuntimeError("capture_cleanup_unverified")
        except BaseException:
            self._capture_cleanup_failed = True
            raise
        finally:
            if not self._capture_lock.acquire(timeout=2):
                self._capture_cleanup_failed = True
                raise RuntimeError("capture_cleanup_deadline")
            try:
                self._last_rgb = None
            finally:
                self._capture_lock.release()
        if self._capture_cleanup_failed:
            raise RuntimeError("capture_cleanup_unverified")


class GstVideoTrack:
    """Wraps a capture bridge as an aiortc VideoStreamTrack without device I/O."""

    def __new__(cls, bridge):
        from aiortc import VideoStreamTrack
        from aiortc.mediastreams import MediaStreamError

        class Track(VideoStreamTrack):
            def __init__(self):
                super().__init__()
                self.clock = CaptureClock()
                from av.video.reformatter import VideoReformatter
                self.reformatter = VideoReformatter()
                self.bridge = bridge
                self.qos = ScreenQoS(bridge.fps, bridge.width, bridge.height)
                self._prepared = None
                self._receiving = False

            def _ensure_live(self):
                scope = self.bridge._encoder_scope
                if (self.readyState != "live" or not self.bridge._running
                        or (scope is not None and
                            (scope.closed or scope.cleanup_failed or not scope.active()))):
                    raise MediaStreamError

            def _can_prefetch(self, budget):
                scope = self.bridge._encoder_scope
                return (budget == (1920, 1080, 60)
                        and scope is not None and scope.backend == "hardware"
                        and not scope.closed and not scope.cleanup_failed
                        and self.readyState == "live" and self.bridge._running
                        and scope.active())

            def _prepare(self, budget, matrix, prefetch=False):
                # One worker owns RGB storage and the PyAV reformatter.
                # This fence is independent of the encoder lock: preparation
                # can overlap encoding but cannot survive successful Stop.
                with self.bridge._capture_lock:
                    self._ensure_live()
                    if prefetch and not self._can_prefetch(budget):
                        return None
                    frame = self.bridge._sample()
                    captured_at = time.monotonic()
                    frame.pts = self.clock.next()
                    frame.time_base = Fraction(1, 90000)
                    self._ensure_live()
                    width, height, _fps = budget
                    result = prepare_screen_frame(frame, width, height,
                                                  self.reformatter, dst_matrix=matrix)
                    self._ensure_live()
                    return result, captured_at

            @staticmethod
            def _observe_future(future):
                # Stop can abandon the consumer, not a running executor call.
                # Consume the exception even then; awaiting still raises it.
                if not future.cancelled():
                    future.exception()

            def stop(self):
                try:
                    super().stop()
                finally:
                    prepared, self._prepared = self._prepared, None
                    if prepared is not None:
                        prepared[2].cancel()

            async def recv(self):
                if self._receiving:
                    raise MediaStreamError
                self._receiving = True
                try:
                    self._ensure_live()
                    await self.qos.pace()
                    self._ensure_live()
                    budget = self.qos.budget
                    matrix = self.bridge.capture_matrix(*budget[:2])
                    result = None
                    if self._prepared is not None:
                        old_budget, old_matrix, future = self._prepared
                        try:
                            prepared = await asyncio.shield(future)
                        except asyncio.CancelledError:
                            future.cancel()
                            raise
                        finally:
                            self._prepared = None
                        self._ensure_live()
                        if (prepared is not None and old_budget == budget
                                and old_matrix == matrix and self._can_prefetch(budget)
                                and 0 <= time.monotonic() - prepared[1] <= 2 / budget[2]):
                            result = prepared[0]
                    if result is None:
                        result, _ = await asyncio.to_thread(self._prepare, budget, matrix)
                    self._ensure_live()
                    if self._can_prefetch(budget):
                        # Exactly one prepared frame, never a backlog. Capture
                        # remains paced by appsink and the next recv's QoS.
                        future = asyncio.get_running_loop().run_in_executor(
                            None, self._prepare, budget, matrix, True)
                        future.add_done_callback(self._observe_future)
                        self._prepared = (budget, matrix, future)
                    return result
                except asyncio.CancelledError:
                    self.stop()
                    raise
                finally:
                    self._receiving = False

        return Track()
