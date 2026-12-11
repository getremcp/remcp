"""Finite screen encoding budgets shared by all native capture backends."""
import re

VIDEO_PROFILES = {
    "economy": (854, 480, 24),
    "balanced": (1280, 720, 15),
    "smooth": (1280, 720, 30),
    "motion": (1280, 720, 60),
    "sharp": (1920, 1080, 24),
}


def video_profile(name):
    if type(name) is not str or name not in VIDEO_PROFILES:
        raise ValueError("Unsupported bounded capture video profile")
    return VIDEO_PROFILES[name]


VIDEO_RTPMAP = re.compile(r"a=rtpmap:(\d+) ([A-Za-z0-9-]+)/\d+\Z")
H264_MOTION_BOUNDS = (852, 480)


def bounded_capture_size(profile, sdp):
    """Scale motion capture once, and only when H.264 is the sole codec.

    Chrome's H.264 Baseline level 3.1 budget cannot carry 720p at 60 Hz, so
    the encoder already caps motion H.264 to 480p. Downscaling in GStreamer
    before the Python RGB copy avoids scaling and converting every 720p
    frame twice. Mixed or unknown codec offers keep the full profile size so
    VP8/VP9/AV1 and encode-selection behavior are unchanged.
    """
    video_profile(profile)
    if profile != "motion" or type(sdp) is not str:
        return None
    lines = sdp.replace("\r\n", "\n").split("\n")
    media = next((line.split() for line in lines if line.startswith("m=video ")), None)
    if media is None or len(media) < 4:
        return None
    mapping = {}
    for line in lines:
        match = VIDEO_RTPMAP.fullmatch(line)
        if match:
            mapping[match.group(1)] = match.group(2).upper()
    payloads = media[3:]
    if not payloads or any(payload not in mapping for payload in payloads):
        return None
    return H264_MOTION_BOUNDS if {mapping[p] for p in payloads} == {"H264"} else None


# Per-process encoder budgets for pinned aiortc 1.15.0. REMB still adjusts
# target_bitrate inside these finite limits; this is not a fixed-rate stream.
VIDEO_BITRATE_BUDGETS = {
    "economy": (600_000, 1_200_000),
    "balanced": (900_000, 2_000_000),
    "smooth": (1_200_000, 3_000_000),
    "motion": (2_000_000, 5_000_000),
    "sharp": (1_600_000, 4_000_000),
}


def install_screen_h264_encoder(motion=False, qos=None):
    """Attach the normalized SDR colour metadata to H.264 VUI.

    aiortc 1.15 creates a libx264 context without copying these properties.
    Keep the upstream RTP packetizer, keyframe requests and REMB setter.
    This factory is scoped to the isolated, single-session media process.
    """
    import av
    from fractions import Fraction
    from aiortc import codecs
    from aiortc.codecs import h264

    class ScreenH264Encoder(h264.H264Encoder):
        def __init__(self):
            super().__init__()
            # Only the selected codec is instantiated. Cap the next source
            # conversion itself to avoid scaling RGB to 720p and then 480p.
            # The first frame can already have been read before negotiation.
            if motion and qos is not None:
                qos.width = min(qos.width, 854)
                qos.height = min(qos.height, 480)

        def _encode_frame(self, frame, force_keyframe):
            # The negotiated Baseline level 3.1 allows 108000 macroblocks/s.
            # 854x480 at 60 Hz fits (54*30*60). VP8 retains the 720p budget.
            if motion and (frame.width > 854 or frame.height > 480):
                frame = prepare_screen_frame(frame, 854, 480)
            # Preserve the existing encoder reconfiguration threshold, and
            # recreate its SPS if the actual frame colour metadata changes.
            color = (frame.colorspace, frame.color_range,
                     frame.color_primaries, frame.color_trc)
            context = self.codec
            if context is not None and (
                    context.width != frame.width or context.height != frame.height
                    or abs(self.target_bitrate - context.bit_rate) / context.bit_rate > .1
                    or self._screen_color != color):
                self.buffer_data = b""
                self.buffer_pts = None
                self.codec = None
            if self.codec is None:
                context = av.CodecContext.create("libx264", "w")
                context.width, context.height = frame.width, frame.height
                context.bit_rate = self.target_bitrate
                context.pix_fmt = "yuv420p"
                context.framerate = Fraction(60 if motion else h264.MAX_FRAME_RATE, 1)
                # Keep the actual capture timestamps for irregular arrivals.
                context.time_base = Fraction(1, 90000 if motion else h264.MAX_FRAME_RATE)
                options = {"level": "31", "tune": "zerolatency"}
                if motion:
                    options["preset"] = "veryfast"
                context.options = options
                context.profile = "Baseline"
                (context.colorspace, context.color_range,
                 context.color_primaries, context.color_trc) = color
                self.codec = context
                self._screen_color = color
            yield from super()._encode_frame(frame, force_keyframe)

    codecs.H264Encoder = ScreenH264Encoder


def configure_video_bitrate(profile, qos=None):
    video_profile(profile)
    from aiortc.codecs import h264, vpx
    install_screen_h264_encoder(motion=profile == "motion", qos=qos)
    initial, maximum = VIDEO_BITRATE_BUDGETS[profile]
    for codec in (h264, vpx):
        codec.DEFAULT_BITRATE = max(codec.MIN_BITRATE, initial)
        codec.MAX_BITRATE = maximum


def prepare_screen_frame(frame, max_width, max_height, reformatter=None):
    """Single SDR conversion: bounded even dimensions and explicit video range.

    VP8's matrix is BT.601. Normalize supported SDR matrices to that common
    baseline; preserve transfer/primaries metadata rather than claim HDR
    tone mapping. Unknown non-RGB matrices retain the library conversion.
    """
    from av.video.reformatter import VideoReformatter
    factor = min(1.0, max_width / frame.width, max_height / frame.height)
    width = max(2, int(frame.width * factor) // 2 * 2)
    height = max(2, int(frame.height * factor) // 2 * 2)
    matrix = {1: "ITU709", 4: "FCC", 5: "ITU601",
              6: "ITU601", 7: "SMPTE240M"}
    fmt = frame.format.name
    rgb = frame.format.is_rgb
    kwargs = {"width": width, "height": height, "format": "yuv420p",
              "interpolation": "BICUBIC", "threads": 2}
    if rgb or frame.colorspace in (0, 2, *matrix):
        kwargs.update(src_colorspace=matrix.get(frame.colorspace, "ITU601"),
                      dst_colorspace="ITU601",
                      src_color_range="JPEG" if rgb or frame.color_range == 2
                      or fmt.startswith("yuvj") else "MPEG",
                      dst_color_range="MPEG")
    result = (reformatter or VideoReformatter()).reformat(frame, **kwargs)
    if "dst_colorspace" in kwargs:
        result.colorspace = 5
        result.color_range = 1
    result.pts, result.time_base = frame.pts, frame.time_base
    return result


class CaptureClock:
    """Monotonic 90 kHz timestamps follow captured time, not nominal FPS."""
    def __init__(self, now=None):
        import time
        self.now = now or time.monotonic
        self.origin = None
        self.last = -1

    def next(self):
        current = self.now()
        if self.origin is None:
            self.origin = current
        self.last = max(self.last + 1, round((current - self.origin) * 90_000))
        return self.last

async def pace_frame(last, fps, now):
    # Anchor to the scheduled instant and absorb timer overshoot up to one
    # full period by shortening the next wait. Charging a moderate oversleep
    # to every frame loses ~23% of the target rate at 60 Hz. A wake-up later
    # than one full period restarts from the real instant; never replay a backlog.
    import asyncio
    if last is None:
        return now()
    period = 1 / fps
    target = last + period
    await asyncio.sleep(max(0, target - now()))
    actual = now()
    return target if actual - target < period else actual


class ScreenQoS:
    """Bounded live FPS/resolution adaptation using authenticated RTCP reports.

    aiortc 1.15 reports fractionLost as the raw RTCP byte (0..255).
    Duplicate reports and missing measurements never drive recovery.
    """
    def __init__(self, fps, width, height, now=None):
        import time
        self.now = now or time.monotonic
        self.fps, self.width, self.height = fps, width, height
        self.level = 0
        self.bad = self.good = 0
        self.baseline = None
        self.last_report = None
        self.last_poll = float("-inf")
        self.last_frame = None
        self.sender = None

    @property
    def budget(self):
        scale = (1.0, .75, .5)[self.level]
        fps = max(8, round(self.fps * (1.0, .67, .4)[self.level]))
        return max(2, int(self.width * scale) // 2 * 2), max(2, int(self.height * scale) // 2 * 2), fps

    def observe(self, stamp, loss_byte, rtt):
        import math
        if stamp is None or stamp == self.last_report:
            return
        if (type(loss_byte) is not int or not 0 <= loss_byte <= 255
                or type(rtt) not in (int, float) or not math.isfinite(rtt)
                or not 0 <= rtt <= 10):
            return
        self.last_report = stamp
        self.baseline = rtt if self.baseline is None else min(rtt, self.baseline + .002)
        excess = rtt - self.baseline
        bad = loss_byte >= 13 or excess >= .12
        good = loss_byte <= 2 and excess <= .035
        self.bad = self.bad + 1 if bad else 0
        self.good = self.good + 1 if good else 0
        if self.bad >= 2 and self.level < 2:
            self.level += 1
            self.bad = self.good = 0
        elif self.good >= 5 and self.level > 0:
            self.level -= 1
            self.bad = self.good = 0

    async def pace(self):
        now = self.now()
        if self.sender is not None and now - self.last_poll >= 1:
            self.last_poll = now
            try:
                stats = await self.sender.getStats()
                for report in stats.values():
                    if report.type == "remote-inbound-rtp" and report.kind == "video":
                        self.observe(report.timestamp, report.fractionLost, report.roundTripTime)
                        break
            except Exception:
                pass  # No fabricated telemetry; keep the last bounded budget.
        # Pull the newest source frame after the delay, not before.
        self.last_frame = await pace_frame(self.last_frame, self.budget[2], self.now)
