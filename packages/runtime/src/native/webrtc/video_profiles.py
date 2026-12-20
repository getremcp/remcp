"""Finite screen encoding budgets shared by all native capture backends.

Colour policy: every capture backend normalizes SDR RGB to yuv420p with an
explicit BT.601 matrix and limited range, which Chrome was measured to render
with max dE2000 0.26. VP8 has no bitstream colour signalling; H.264 carries
complete VUI (matrix, range, BT.709 primaries/transfer). An opt-in BT.709
matrix path remains available but is off because Chrome measured it slightly
worse (max dE2000 2.04 on the same card).
"""
import copy
import logging
import os
import re

VIDEO_PROFILES = {
    "economy": (854, 480, 24),
    "balanced": (1280, 720, 15),
    "smooth": (1280, 720, 30),
    "motion": (1280, 720, 60),
    "sharp": (1920, 1080, 24),
    "ultra": (1920, 1080, 60),
}


def video_profile(name):
    if type(name) is not str or name not in VIDEO_PROFILES:
        raise ValueError("Unsupported bounded capture video profile")
    return VIDEO_PROFILES[name]


def _env_on(name, environ=None, default="1"):
    return (os.environ if environ is None else environ).get(name, default) != "0"


VIDEO_RTPMAP = re.compile(r"a=rtpmap:(\d+) ([A-Za-z0-9-]+)/\d+\Z")
H264_LOW_MOTION_BOUNDS = (854, 480)


def h264_motion_bounds(environ=None):
    """H.264 motion is 720p60 (level 3.2) by default.

    REMCP_WEBRTC_H264_MOTION_HD=0 restores the historical 480p cap for a
    device whose hardware decoder rejects the level-3.2 bitstream.
    """
    return ((1280, 720) if _env_on("REMCP_WEBRTC_H264_MOTION_HD", environ)
            else H264_LOW_MOTION_BOUNDS)


def bounded_capture_size(profile, sdp, environ=None):
    """Scale motion capture once, and only when H.264 is the sole codec.

    Downscaling in GStreamer before the Python RGB copy avoids scaling and
    converting every 720p frame twice. Mixed or unknown codec offers keep the
    full profile size so VP8 and encode-selection behavior are unchanged.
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
    if {mapping[p] for p in payloads} != {"H264"}:
        return None
    bounds = h264_motion_bounds(environ)
    return None if bounds == VIDEO_PROFILES[profile][:2] else bounds


# Per-process encoder budgets for pinned aiortc 1.15.0. REMB still adjusts
# target_bitrate inside these finite limits; this is not a fixed-rate stream.
# Initial values stay conservative so a new session does not burst a relay.
VIDEO_BITRATE_BUDGETS = {
    "economy": (600_000, 1_200_000),
    "balanced": (900_000, 2_000_000),
    "smooth": (1_200_000, 3_000_000),
    "motion": (2_000_000, 5_000_000),
    "sharp": (1_600_000, 6_000_000),
    "ultra": (2_000_000, 10_000_000),
}

# H.264 levels: (level_idc, max frame size in macroblocks, max MB/s).
H264_LEVELS = (
    (31, 3600, 108_000),
    (32, 5120, 216_000),
    (40, 8192, 245_760),
    (42, 8704, 522_240),
    (50, 22_080, 589_824),
    (51, 36_864, 983_040),
    (52, 36_864, 2_073_600),
)


def h264_level(width, height, fps):
    """Lowest H.264 level that legally carries this frame size and cadence.

    aiortc's SDP answer remains constrained-baseline level 3.1; the encoder's
    SPS is authoritative for decoders and must not advertise an illegal level.
    1080p24/30 requires 4.0 and 1080p60 requires 4.2.
    """
    macroblocks = ((width + 15) // 16) * ((height + 15) // 16)
    for level, max_frame, max_rate in H264_LEVELS:
        if macroblocks <= max_frame and macroblocks * fps <= max_rate:
            return f"{level:02d}"
    return f"{H264_LEVELS[-1][0]:02d}"


H264_RTPMAP = re.compile(r"a=rtpmap:(\d+) H264/90000", re.I)
H264_FMTP = re.compile(r"a=fmtp:(\d+) ([^\r\n]*)", re.I)
_VIDEO_CODEC_DEFAULTS = None


def _video_codec_defaults():
    """Snapshot aiortc's original video capabilities before any session patch."""
    global _VIDEO_CODEC_DEFAULTS
    from aiortc.codecs import CODECS
    if _VIDEO_CODEC_DEFAULTS is None:
        _VIDEO_CODEC_DEFAULTS = copy.deepcopy(CODECS["video"])
    return copy.deepcopy(_VIDEO_CODEC_DEFAULTS)


def h264_offer_entries(sdp):
    """Return H.264 payloads from an offer with their fmtp parameters."""
    if type(sdp) is not str:
        return []
    payloads = {match.group(1) for match in H264_RTPMAP.finditer(
        sdp.replace("\r\n", "\n"))}
    entries = []
    for match in H264_FMTP.finditer(sdp.replace("\r\n", "\n")):
        payload = match.group(1)
        if payload not in payloads:
            continue
        params = {}
        for part in match.group(2).split(";"):
            key, _, value = part.partition("=")
            if key.strip():
                params[key.strip().lower()] = value.strip()
        profile = params.get("profile-level-id", "42e01f").lower()
        if len(profile) != 6:
            continue
        try:
            level = int(profile[4:], 16)
            mode = int(params.get("packetization-mode", "0"))
        except ValueError:
            continue
        if level < 10 or mode not in (0, 1):
            continue
        entries.append({
            "payload": payload,
            "profile": profile[:4],
            "level": level,
            "mode": mode,
            "asymmetry": params.get("level-asymmetry-allowed", "0") == "1",
        })
    return entries


def _h264_offer_choice(sdp):
    """Pick the profile aiortc can actually encode: constrained, then baseline."""
    entries = [entry for entry in h264_offer_entries(sdp) if entry["mode"] == 1]
    for profile in ("42e0", "4200"):
        matching = [entry for entry in entries if entry["profile"] == profile]
        if matching:
            return profile, matching[0]
    return None, None


def configure_h264_codecs(sdp, level, profile):
    """Project only the offered H.264 profile into aiortc's answer capabilities.

    aiortc compares only the H.264 profile (not the level), so setting the
    local capability's profile-level-id is what makes the answer advertise the
    same level as the encoder SPS. Keeping one profile avoids an answer that
    offers both Baseline and Constrained Baseline to the browser.
    """
    from aiortc.codecs import CODECS, is_rtx
    codecs = []
    kept = set()
    for codec in _video_codec_defaults():
        if codec.mimeType.lower() == "video/h264":
            if profile is None:
                continue
            local_profile = codec.parameters.get("profile-level-id", "42e01f")[:4].lower()
            if local_profile != profile:
                continue
            codec.parameters["profile-level-id"] = f"{profile}{level:02x}"
            codecs.append(codec)
            kept.add(codec.payloadType)
        elif is_rtx(codec):
            if codec.parameters.get("apt") in kept:
                codecs.append(codec)
        else:
            codecs.append(codec)
            kept.add(codec.payloadType)
    CODECS["video"] = codecs


def reset_h264_codecs():
    from aiortc.codecs import CODECS
    CODECS["video"] = _video_codec_defaults()


def negotiate_screen_codecs(profile, sdp, environ=None):
    """Choose a browser-safe profile and advertise its real H.264 level.

    Returns the effective profile. High-resolution profiles are only kept when
    the offered H.264 payload allows level asymmetry (the browser's normal
    answer to a level-3.1 offer). Otherwise the session falls back to the
    legal 720p30 level-3.1 profile instead of sending a 4.x SPS under 3.1.
    """
    width, height, fps = video_profile(profile)
    if profile == "motion":
        width, height = h264_motion_bounds(environ)
    desired = int(h264_level(width, height, min(fps, 60)))
    offer_profile, entry = _h264_offer_choice(sdp)
    if offer_profile is None:
        # H.264 is not negotiable (VP8-only or unsupported profile). Let the
        # answer select VP8; do not advertise a stream aiortc cannot encode.
        configure_h264_codecs(sdp, 31, None)
        return profile
    level = desired
    effective = profile
    if desired > 31 and not entry["asymmetry"]:
        effective = "smooth"
        level = 31
    configure_h264_codecs(sdp, level, offer_profile)
    return effective


def install_screen_h264_encoder(profile, qos=None, environ=None, hardware_scope=None):
    """Attach screen colour metadata, legal level and a real-time preset.

    aiortc 1.15 creates a libx264 context without copying these properties.
    Keep the upstream RTP packetizer, keyframe requests and REMB setter.
    This factory is scoped to the isolated, single-session media process.
    """
    import av
    from fractions import Fraction
    from aiortc import codecs
    from aiortc.codecs import h264

    width, height, fps = video_profile(profile)
    motion = profile == "motion"
    motion_bounds = h264_motion_bounds(environ)
    # Measured in Chrome: BT.601 matrix + complete VUI is more accurate than
    # converting HD to BT.709 (max dE2000 0.26 vs 2.04 on the QA card). Keep
    # 601 as the default; the 709 path remains an opt-in experiment.
    hd_colour = _env_on("REMCP_WEBRTC_H264_HD_709", environ, "0")
    level_width, level_height = ((motion_bounds if motion and
                                  motion_bounds != VIDEO_PROFILES[profile][:2]
                                  else (width, height)))
    level = h264_level(level_width, level_height, min(fps, 60))
    if motion and motion_bounds != VIDEO_PROFILES[profile][:2] and qos is not None:
        qos.width = min(qos.width, motion_bounds[0])
        qos.height = min(qos.height, motion_bounds[1])

    class ScreenH264Encoder(h264.H264Encoder):
        def __init__(self):
            super().__init__()
            self.reformatter = None
            self._screen_profile = profile
            self._screen_fps = fps
            self._screen_level = level
            self._screen_hd_colour = hd_colour

        def _screen_frame(self, frame):
            from av.video.reformatter import VideoReformatter
            if self.reformatter is None:
                self.reformatter = VideoReformatter()
            if (motion and motion_bounds != VIDEO_PROFILES[profile][:2]
                    and (frame.width > motion_bounds[0] or frame.height > motion_bounds[1])):
                frame = prepare_screen_frame(frame, motion_bounds[0],
                                             motion_bounds[1], self.reformatter)
            # VP8 keeps BT.601 (no signalling). The opt-in H.264 HD 709 path
            # converts only when explicitly enabled.
            if (self._screen_hd_colour and frame.height >= 720
                    and frame.colorspace != 1):
                frame = prepare_screen_frame(frame, frame.width, frame.height,
                                             self.reformatter,
                                             dst_matrix="ITU709")
            return frame

        def _encode_frame(self, frame, force_keyframe):
            frame = self._screen_frame(frame)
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
                context.framerate = Fraction(self._screen_fps, 1)
                # Keep captured timestamps; the track supplies a 90 kHz clock.
                context.time_base = Fraction(1, 90000)
                context.gop_size = max(1, self._screen_fps * 5)
                context.max_b_frames = 0
                context.options = {"level": self._screen_level,
                                   "tune": "zerolatency",
                                   "preset": "veryfast"}
                context.profile = "Baseline"
                (context.colorspace, context.color_range,
                 context.color_primaries, context.color_trc) = color
                self.codec = context
                self._screen_color = color
            yield from super()._encode_frame(frame, force_keyframe)

    codecs.H264Encoder = ScreenH264Encoder if hardware_scope is None else hardware_scope.wrap(ScreenH264Encoder)


def configure_video_bitrate(profile, qos=None, environ=None, hardware_scope=None):
    video_profile(profile)
    from aiortc.codecs import h264, vpx
    install_screen_h264_encoder(profile, qos, environ, hardware_scope)
    initial, maximum = VIDEO_BITRATE_BUDGETS[profile]
    for codec in (h264, vpx):
        codec.DEFAULT_BITRATE = max(codec.MIN_BITRATE, initial)
        codec.MAX_BITRATE = maximum


def prepare_screen_frame(frame, max_width, max_height, reformatter=None,
                         dst_matrix="ITU601"):
    """Single SDR conversion: bounded even dimensions and explicit video range.

    RGB screen content is converted through an explicit matrix. VP8's implied
    matrix is BT.601. H.264 signals the chosen matrix plus complete VUI. The
    optional BT.709 matrix conversion is a sub-millisecond same-size operation.
    """
    from av.video.reformatter import VideoReformatter
    factor = min(1.0, max_width / frame.width, max_height / frame.height)
    width = max(2, int(frame.width * factor) // 2 * 2)
    height = max(2, int(frame.height * factor) // 2 * 2)
    hd = frame.height >= 720
    matrix = {1: "ITU709", 4: "FCC", 5: "ITU601",
              6: "ITU601", 7: "SMPTE240M"}
    fmt = frame.format.name
    rgb = frame.format.is_rgb
    target = "ITU709" if str(dst_matrix).upper() in ("ITU709", "709") else "ITU601"
    target_enum = 1 if target == "ITU709" else 5
    if (fmt == "yuv420p" and width == frame.width and height == frame.height
            and frame.colorspace == target_enum and frame.color_range == 1
            and frame.color_primaries == 1 and frame.color_trc == 1):
        return frame
    # Unspecified SDR matrices follow the HD/SD convention; explicit 601
    # matrices (5/6) are preserved rather than silently re-tagged.
    default_src = "ITU709" if hd else "ITU601"
    kwargs = {"width": width, "height": height, "format": "yuv420p",
              "interpolation": "BICUBIC", "threads": 2}
    if rgb or frame.colorspace in (0, 2, *matrix):
        kwargs.update(src_colorspace=matrix.get(frame.colorspace, default_src),
                      dst_colorspace=target,
                      src_color_range="JPEG" if rgb or frame.color_range == 2
                      or fmt.startswith("yuvj") else "MPEG",
                      dst_color_range="MPEG")
    result = (reformatter or VideoReformatter()).reformat(frame, **kwargs)
    if "dst_colorspace" in kwargs:
        result.colorspace = target_enum
        result.color_range = 1
        # Complete the VUI: sRGB screen content uses BT.709 primaries and
        # transfer. Missing primaries/transfer made libx264 omit the VUI.
        result.color_primaries = 1
        result.color_trc = 1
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
    """Bounded FPS adaptation using authenticated RTCP reports.

    Bitrate-bound screen content keeps native resolution and spends reduced
    bandwidth on cadence; only the deepest level trims pixels. A relayed TURN
    path adds 40-90 ms RTT, so only sustained loss or a severe RTT spike above
    the session baseline degrades; three clean reports recover without
    requiring the historical minimum. aiortc 1.15 reports fractionLost as the
    raw RTCP byte (0..255); duplicate or missing reports never drive recovery.
    """

    LOSS_BAD = 13      # >=5.1 % of packets lost
    LOSS_GOOD = 5      # <=2.0 %
    RTT_BAD = .4       # >=400 ms above the session baseline (relay spike)
    RTT_GOOD = .1      # <=100 ms above the session baseline
    DOWN_AFTER = 2
    UP_AFTER = 3
    FPS_STEPS = (1.0, .7, .45)
    SCALE_STEPS = (1.0, 1.0, .75)
    MIN_FPS = 10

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
        self.reason = "initial"

    @property
    def budget(self):
        scale = self.SCALE_STEPS[self.level]
        fps = max(self.MIN_FPS, round(self.fps * self.FPS_STEPS[self.level]))
        return (max(2, int(self.width * scale) // 2 * 2),
                max(2, int(self.height * scale) // 2 * 2), fps)

    def _set_level(self, level, reason):
        if level == self.level:
            return
        self.level, self.reason = level, reason
        logging.getLogger("remcp.webrtc.qos").info(
            "screen_qos level=%d reason=%s budget=%dx%d@%d",
            level, reason, *self.budget)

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
        lossy = loss_byte >= self.LOSS_BAD
        bad = lossy or excess >= self.RTT_BAD
        good = loss_byte <= self.LOSS_GOOD and excess <= self.RTT_GOOD
        self.bad = self.bad + 1 if bad else 0
        self.good = self.good + 1 if good else 0
        if self.bad >= self.DOWN_AFTER and self.level < len(self.FPS_STEPS) - 1:
            self.bad = 0
            self.good = 0
            self._set_level(self.level + 1, "loss" if lossy else "rtt")
        elif self.good >= self.UP_AFTER and self.level > 0:
            self.bad = 0
            self.good = 0
            self._set_level(self.level - 1, "recovered")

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
