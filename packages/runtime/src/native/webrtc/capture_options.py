"""Fixed native capture input and bounded options; no media dependency."""

DEFAULT_MAC_CURSOR_ENV = "REMCP_WEBRTC_MAC_CURSOR"


def native_capture_options(source, cursor_embedded, fps, environ=None):
    """Return (input_name, options, cursor_embedded) for one screen source.

    macOS AVFoundation can composite the real pointer into the frame. Without
    it the browser draws a synthetic cursor, which looks like input lag on a
    relayed low-bandwidth stream. REMCP_WEBRTC_MAC_CURSOR=0 keeps the old
    synthetic overlay. No other source maps this option.
    """
    env = {} if environ is None else environ
    if source == "avfoundation":
        options = {"framerate": str(fps), "pixel_format": "nv12"}
        if cursor_embedded and env.get(DEFAULT_MAC_CURSOR_ENV, "1") != "0":
            options["capture_cursor"] = "1"
            options["capture_mouse_clicks"] = "1"
            return "Capture screen 0:none", options, True
        return "Capture screen 0:none", options, False
    return "desktop", {"framerate": str(fps),
                        "draw_mouse": "1" if cursor_embedded else "0"}, cursor_embedded
