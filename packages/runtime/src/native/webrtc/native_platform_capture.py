"""Fail-closed, in-process macOS/Windows/X11 desktop capture for aiortc.

FFmpeg/PyAV is loaded inside the isolated stdio worker. No OS permission
bypass, external capture process, camera, microphone or user-selected input.
The single user-approved desktop is the only permitted native media source.
"""
import asyncio
import ctypes
import sys

from aiortc import VideoStreamTrack
from aiortc.mediastreams import MediaStreamError
from video_profiles import video_profile, prepare_screen_frame, ScreenQoS


def native_source_allowed(source, platform=None):
    target = platform or sys.platform
    return ((target == "darwin" and source == "avfoundation")
            or (target == "win32" and source == "gdigrab")
            or (target == "linux" and source == "x11"))


def native_permission_granted(platform=None, *, mac_framework=None,
                              windows_kernel=None, windows_user32=None):
    """Preflight native consent/session without prompting or capturing pixels."""
    target = platform or sys.platform
    if target == "linux":
        from xorg_capture import x11_owner_display
        return x11_owner_display() is not None
    if target == "darwin":
        try:
            framework = mac_framework or ctypes.CDLL(
                "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
            method = framework.CGPreflightScreenCaptureAccess
            try:
                method.restype = ctypes.c_bool
            except AttributeError:
                pass  # Python test double, not a ctypes function.
            return bool(method())
        except (OSError, AttributeError, ValueError):
            return False
    if target == "win32":
        try:
            kernel = windows_kernel or ctypes.WinDLL("kernel32", use_last_error=True)
            active = kernel.WTSGetActiveConsoleSessionId()
            process_id = kernel.GetCurrentProcessId()
            session_id = ctypes.c_ulong(0)
            ok = kernel.ProcessIdToSessionId(process_id, ctypes.byref(session_id))
            if (not ok or session_id.value == 0 or
                    session_id.value != active or active == 0xFFFFFFFF):
                return False
            if windows_kernel is not None and windows_user32 is None:
                return True  # Pure session checker in injected unit tests.
            from ctypes import wintypes
            user32 = windows_user32 or ctypes.WinDLL("user32", use_last_error=True)
            if windows_user32 is None:
                user32.OpenInputDesktop.argtypes = [
                    wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
                user32.OpenInputDesktop.restype = wintypes.HANDLE
                user32.CloseDesktop.argtypes = [wintypes.HANDLE]
                user32.CloseDesktop.restype = wintypes.BOOL
                user32.GetUserObjectInformationW.argtypes = [
                    wintypes.HANDLE, wintypes.INT, ctypes.c_void_p,
                    wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
                user32.GetUserObjectInformationW.restype = wintypes.BOOL
            desktop = user32.OpenInputDesktop(0, False, 0x0001)
            if not desktop:
                return False
            try:
                # Screen capture must never follow UAC/lock-screen desktops.
                name = ctypes.create_unicode_buffer(64)
                required = wintypes.DWORD(0)
                if not user32.GetUserObjectInformationW(
                        desktop, 2, name, ctypes.sizeof(name),
                        ctypes.byref(required)):
                    return False
                return name.value.casefold() == "default"
            finally:
                user32.CloseDesktop(desktop)
        except (OSError, AttributeError, ValueError):
            return False
    return False


def bound_video_frame(frame, max_width=1280, max_height=800):
    """Reduce encoded screen area without distorting its native aspect ratio."""
    factor = min(1.0, max_width / frame.width, max_height / frame.height)
    if factor >= 1.0:
        return frame
    width = max(2, (int(frame.width * factor) // 2) * 2)
    height = max(2, (int(frame.height * factor) // 2) * 2)
    resized = frame.reformat(width=width, height=height, format="yuv420p")
    resized.pts = frame.pts
    resized.time_base = frame.time_base
    return resized


class PermissionGuardedDesktopTrack(VideoStreamTrack):
    """Per-frame native screen permission guard around an aiortc video track.

    Rechecks the interactive Windows desktop (or macOS screen entitlement)
    before touching the source, and after awaiting the native frame. If a lock
    or revocation happens while FFmpeg is blocked reading pixels, no sampled
    frame can proceed to the encoder after that observed revocation.
    """

    def __init__(self, source_track, platform, permission_check=native_permission_granted,
                 profile="balanced"):
        super().__init__()
        self.source_track = source_track
        self.platform = platform
        self.permission_check = permission_check
        self.max_width, self.max_height, fps = video_profile(profile)
        self.qos = ScreenQoS(fps, self.max_width, self.max_height)
        from av.video.reformatter import VideoReformatter
        self.reformatter = VideoReformatter()

    def require_permission(self):
        try:
            granted = bool(self.permission_check(self.platform))
        except Exception:
            granted = False
        if not granted:
            self.stop()
            raise PermissionError("native_screen_permission_revoked")

    async def recv(self):
        if self.readyState != "live":
            raise MediaStreamError
        await self.qos.pace()
        if self.readyState != "live":
            raise MediaStreamError
        self.require_permission()
        frame = await self.source_track.recv()
        self.require_permission()
        width, height, _fps = self.qos.budget
        result = await asyncio.to_thread(prepare_screen_frame, frame, width,
                                         height, self.reformatter)
        if self.readyState != "live":
            raise MediaStreamError
        self.require_permission()
        return result

    def stop(self):
        super().stop()
        if self.source_track is not None:
            source, self.source_track = self.source_track, None
            source.stop()


class LatestNativeFrameQueue(asyncio.Queue):
    """Bound aiortc 1.15's real-time raw-frame queue to a single frame.

    Unlike a blocking bounded queue, the producer never accumulates blocked
    put() coroutines. EOF supersedes every frame and cannot be overwritten.
    This adapter is used only before MediaPlayer starts its capture thread.
    """
    def __init__(self):
        super().__init__(maxsize=1)
        self.ended = False

    def put_nowait(self, item):
        if self.ended:
            return
        if self.full():
            super().get_nowait()
            self.task_done()
        if item is None:
            self.ended = True
        super().put_nowait(item)

    async def put(self, item):
        self.put_nowait(item)


class NativeDesktopCapture:
    """One trusted screen source and stoppable aiortc MediaPlayer video track."""

    def __init__(self, source, *, platform=None, media_player_cls=None,
                 permission_check=native_permission_granted, profile="balanced",
                 cursor_embedded=True):
        _width, _height, fps = video_profile(profile)
        target = platform or sys.platform
        if not native_source_allowed(source, target):
            raise ValueError("invalid_native_screen_source")
        if not permission_check(target):
            raise PermissionError("native_screen_permission_or_session_unavailable")
        self.cursor_embedded = cursor_embedded and source != "avfoundation"
        if source == "x11":
            from xorg_capture import X11VideoTrack
            self.player = None
            self.track = PermissionGuardedDesktopTrack(
                X11VideoTrack(fps=fps, cursor_embedded=self.cursor_embedded), target,
                permission_check=permission_check, profile=profile)
            return
        real_media_player = media_player_cls is None
        if real_media_player:
            from aiortc.contrib.media import MediaPlayer
            media_player_cls = MediaPlayer
        if source == "avfoundation":
            input_name = "Capture screen 0:none"
            options = {"framerate": str(fps), "pixel_format": "nv12"}
        else:
            input_name = "desktop"
            options = {"framerate": str(fps), "draw_mouse": "1" if self.cursor_embedded else "0"}
        self.player = media_player_cls(input_name, format=source, options=options)
        self.track = None
        try:
            raw_track = getattr(self.player, "video", None)
            if raw_track is None:
                raise RuntimeError("native_video_track_unavailable")
            if getattr(self.player, "audio", None) is not None:
                raise RuntimeError("native_audio_track_forbidden")
            if real_media_player:
                from aiortc.contrib.media import MediaRelay
                # Pinned aiortc's raw queue is otherwise unbounded, even
                # behind an unbuffered relay. Fail closed if its contract
                # changes instead of silently reintroducing a frame backlog.
                if type(getattr(raw_track, "_queue", None)) is not asyncio.Queue or not raw_track._queue.empty():
                    raise RuntimeError("native_capture_queue_contract_changed")
                raw_track._queue = LatestNativeFrameQueue()
                self.relay = MediaRelay()
                self.track = PermissionGuardedDesktopTrack(
                    self.relay.subscribe(raw_track, buffered=False), target,
                    permission_check=permission_check, profile=profile)
            else:
                self.track = raw_track
        except BaseException:
            self.close()
            raise

    def close(self):
        track, self.track = self.track, None
        player, self.player = self.player, None
        raw = getattr(player, "video", None)
        audio = getattr(player, "audio", None)
        # aiortc 1.15.0 has no MediaPlayer.close(): stopping its source
        # tracks invokes _stop(), which joins the worker and closes AV.
        # A MediaRelay proxy is not the source; stop it even on setup errors.
        try:
            if track is not None:
                track.stop()
        finally:
            try:
                if raw is not None and raw is not track:
                    raw.stop()
            finally:
                if audio is not None and audio is not raw and audio is not track:
                    audio.stop()
