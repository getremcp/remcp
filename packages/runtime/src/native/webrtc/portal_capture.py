"""OS-authorized XDG ScreenCast grant for an isolated localhost-only proof.

The first capture requires the system picker. Persistent mode uses only
OS-issued restore tokens for a monitor that the owner already approved.
The OS may show the picker again when a token expires or is revoked.
"""
import asyncio
import os
import secrets
import threading

import gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib

from portal_token_store import valid_token

SERVICE = "org.freedesktop.portal.Desktop"
DESKTOP = "/org/freedesktop/portal/desktop"
SCREENCAST = "org.freedesktop.portal.ScreenCast"
TIMEOUT_SECONDS = 45


class ScreenCastRequestTimeout(TimeoutError):
    """The desktop portal did not answer an owner-consent request in time."""



async def _joined_portal_call(call, *args):
    """Cancellation does not interrupt a blocking D-Bus thread.

    Join the bounded native call before releasing its owning resources.
    Repeated task cancellation cannot allow a late portal side effect to
    cross the cleanup barrier.
    """
    task = asyncio.create_task(asyncio.to_thread(call, *args))
    cancelled = None
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError as error:
            cancelled = error
        except Exception:
            break
    if cancelled is not None:
        if not task.cancelled():
            task.exception()
        raise cancelled
    return task.result()


def unwrap(value):
    return value.unpack() if isinstance(value, GLib.Variant) else value


def stream_from_response(results):
    streams = unwrap(results.get("streams"))
    if not isinstance(streams, (tuple, list)) or len(streams) != 1:
        raise RuntimeError("Portal did not grant exactly one screen source")
    node_id, properties = streams[0]
    if type(node_id) is not int or not 0 < node_id < 2**32:
        raise RuntimeError("Invalid PipeWire node ID")
    source_type = unwrap(properties.get("source_type"))
    if type(source_type) is not int or source_type != 1:
        raise RuntimeError("Expected a verified monitor source from the OS portal")
    serial = unwrap(properties.get("pipewire-serial"))
    if type(serial) is not int or not 0 < serial < 2**64:
        serial = None
    return node_id, serial


def screen_source_options(remember=False, restore_token=None, cursor_embedded=True):
    """Create the portal's monitor-only grant request."""
    if restore_token is not None and (not remember or not valid_token(restore_token)):
        raise ValueError("Invalid ScreenCast restoration request")
    options = {"types": GLib.Variant("u", 1),
               "multiple": GLib.Variant("b", False),
               "cursor_mode": GLib.Variant("u", 2 if cursor_embedded else 1),
               "persist_mode": GLib.Variant("u", 2 if remember else 0)}
    if restore_token:
        options["restore_token"] = GLib.Variant("s", restore_token)
    return options


class ScreenCastGrant:
    def __init__(self, *, remember=False, restore_token=None, token_received=None,
                 cursor_embedded=True):
        if restore_token is not None and (not remember or not valid_token(restore_token)):
            raise ValueError("Invalid ScreenCast restoration request")
        self.cursor_embedded = cursor_embedded
        self.remember = remember
        self.restore_token = restore_token
        self.new_restore_token = None
        self.token_received = token_received
        self.event_loop = asyncio.get_running_loop()
        self.connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.glib_loop = GLib.MainLoop()
        self.glib_thread = threading.Thread(
            target=self.glib_loop.run, daemon=True, name="remcp-portal-response")
        self.glib_thread.start()
        self.session = None
        self.closed = False
        self.closed_event = asyncio.Event()
        self.fd = None
        self._closed_subscription = None
        self._pending_requests = {}
        self._start_task = None
        self._start_done = None
        self._close_task = None

    async def _close_request(self, path):
        """Release an unfinished OS-owned dialog without granting permission."""
        try:
            await _joined_portal_call(
                self.connection.call_sync, SERVICE, path,
                "org.freedesktop.portal.Request", "Close", None, None,
                Gio.DBusCallFlags.NONE, 3_000, None)
        except GLib.Error:
            # The request may have disappeared at the same moment it was closed.
            pass

    async def _request(self, method, signature, args, extras=None):
        if self.closed:
            raise RuntimeError("Portal already closed")
        token = "remcp_" + secrets.token_hex(12)
        opts = {"handle_token": GLib.Variant("s", token)}
        if extras:
            opts.update(extras)
        unique = self.connection.get_unique_name()
        if not unique or not unique.startswith(":"):
            raise RuntimeError("Missing session bus unique name")
        expected_path = ("/org/freedesktop/portal/desktop/request/" +
                         unique[1:].replace(".", "_") + "/" + token)
        future = self.event_loop.create_future()

        def response(_connection, _sender, path, _interface, _member, parameters, _data):
            if path != expected_path or future.done():
                return
            status, result = parameters.unpack()
            self.event_loop.call_soon_threadsafe(
                lambda: not future.done() and future.set_result((status, result)))

        subscription = self.connection.signal_subscribe(
            SERVICE, "org.freedesktop.portal.Request", "Response",
            expected_path, None, Gio.DBusSignalFlags.NONE, response, None)
        self._pending_requests[expected_path] = future
        answered = False
        try:
            params = GLib.Variant(signature, (*args, opts))
            reply = await _joined_portal_call(
                self.connection.call_sync, SERVICE, DESKTOP, SCREENCAST, method,
                params, GLib.VariantType("(o)"), Gio.DBusCallFlags.NONE,
                15_000, None)
            if reply.unpack()[0] != expected_path:
                raise RuntimeError("Unexpected ScreenCast request path")
            try:
                status, result = await asyncio.wait_for(future, TIMEOUT_SECONDS)
            except asyncio.TimeoutError as error:
                raise ScreenCastRequestTimeout(
                    "ScreenCast system approval timed out") from error
            answered = True
            if status != 0:
                raise PermissionError("Screen sharing was declined or cancelled")
            return result
        finally:
            self._pending_requests.pop(expected_path, None)
            # Stop may have rejected the response before the blocking call
            # returned. Consume its exception even when nobody awaited it.
            if not future.done():
                future.cancel()
            elif not future.cancelled():
                future.exception()
            self.connection.signal_unsubscribe(subscription)
            if not answered:
                # A timeout, cancellation, or Stop must not leave a stale
                # permission picker that can approve a later session.
                await self._close_request(expected_path)

    def _remember_start_token(self, token):
        """Save the replacement at Start(), before PipeWire setup can fail.

        XDG restore tokens are one-use. The caller keeps the exclusive token
        reservation and supplies an owner-only atomic persistence callback.
        """
        if not self.remember:
            return
        if valid_token(token):
            self.new_restore_token = token
            if self.token_received:
                self.token_received(token)
        elif self.restore_token and self.token_received:
            self.token_received(None)

    async def start(self):
        if self.session or self.closed or self._start_task is not None:
            raise RuntimeError("Portal grant already used")
        self._start_task = asyncio.current_task()
        self._start_done = asyncio.Event()
        try:
            # XDG Session paths are derived from the caller's unique D-Bus
            # name and the supplied random session_handle_token. Reserve
            # this exact path before CreateSession can race with Stop.
            unique = self.connection.get_unique_name()
            if not unique or not unique.startswith(":"):
                raise RuntimeError("Missing session bus unique name")
            token = "remcp_" + secrets.token_hex(12)
            self.session = ("/org/freedesktop/portal/desktop/session/" +
                            unique[1:].replace(".", "_") + "/" + token)
            created = await self._request(
                "CreateSession", "(a{sv})", (),
                {"session_handle_token": GLib.Variant("s", token)})
            handle = unwrap(created.get("session_handle"))
            if handle != self.session:
                raise RuntimeError("Invalid ScreenCast session handle")
            if self.closed:
                raise RuntimeError("Screen sharing was stopped during OS consent")

            def session_closed(_conn, _sender, _path, _interface, _signal, _args, _data):
                self.event_loop.call_soon_threadsafe(self.closed_event.set)

            self._closed_subscription = self.connection.signal_subscribe(
                SERVICE, "org.freedesktop.portal.Session", "Closed",
                self.session, None, Gio.DBusSignalFlags.NONE,
                session_closed, None)
            await self._request("SelectSources", "(oa{sv})", (self.session,),
                                screen_source_options(self.remember, self.restore_token,
                                                      self.cursor_embedded))
            # The desktop consent dialogue is displayed by the OS, not by
            # this application. Never bypass rejection or try X11 fallback.
            started = await self._request(
                "Start", "(osa{sv})", (self.session, ""))
            if self.closed:
                raise RuntimeError("Screen sharing was stopped during OS consent")
            token = unwrap(started.get("restore_token"))
            self._remember_start_token(token)
            node_id, serial = stream_from_response(started)
            result, fds = await _joined_portal_call(
                self.connection.call_with_unix_fd_list_sync,
                SERVICE, DESKTOP, SCREENCAST, "OpenPipeWireRemote",
                GLib.Variant("(oa{sv})", (self.session, {})),
                GLib.VariantType("(h)"), Gio.DBusCallFlags.NONE,
                10_000, None, None)
            index = result.unpack()[0]
            if not fds or type(index) is not int or index < 0:
                raise RuntimeError("No portal-scoped PipeWire file descriptor")
            fd = fds.get(index)
            if not isinstance(fd, int) or fd < 0:
                raise RuntimeError("Invalid portal PipeWire descriptor")
            if self.closed:
                os.close(fd)
                raise RuntimeError("Screen sharing was stopped during negotiation")
            self.fd = fd
            return fd, node_id, serial
        except BaseException:
            # An external Stop waits for this start to finish. Do not
            # await that same Stop from inside start's exception handler.
            if self._close_task is None:
                await self.close()
            raise
        finally:
            self._start_done.set()
            self._start_task = None

    async def close(self):
        if self._close_task is None:
            self.closed = True
            self.closed_event.set()
            for future in tuple(self._pending_requests.values()):
                if not future.done():
                    future.set_exception(PermissionError(
                        "Screen sharing stopped before OS approval"))
            wait_start = self._start_task is not None and self._start_task is not asyncio.current_task()
            self._close_task = asyncio.create_task(self._finish_close(wait_start))
        await asyncio.shield(self._close_task)

    async def _finish_close(self, wait_start):
        if wait_start:
            await self._start_done.wait()
        failure = None
        try:
            if self._closed_subscription:
                try:
                    self.connection.signal_unsubscribe(self._closed_subscription)
                    self._closed_subscription = None
                except Exception as error:
                    failure = error
            if self.fd is not None:
                try:
                    os.close(self.fd)
                    self.fd = None
                except OSError as error:
                    failure = failure or error
            if self.session:
                try:
                    await asyncio.to_thread(
                        self.connection.call_sync, SERVICE, self.session,
                        "org.freedesktop.portal.Session", "Close", None,
                        None, Gio.DBusCallFlags.NONE, 3_000, None)
                    self.session = None
                except GLib.Error as error:
                    # Only an explicitly absent object confirms that the
                    # session is gone. A transport timeout is not a receipt.
                    if Gio.DBusError.get_remote_error(error) == "org.freedesktop.DBus.Error.UnknownObject":
                        self.session = None
                    else:
                        failure = failure or error
        finally:
            self.glib_loop.quit()
            await asyncio.to_thread(self.glib_thread.join, 2)
        if failure is not None:
            raise failure


def preflight_portal():
    """Safe read-only inspection. Does not create a session or prompt."""
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    reply = bus.call_sync(
        SERVICE, DESKTOP, "org.freedesktop.DBus.Properties", "Get",
        GLib.Variant("(ss)", (SCREENCAST, "AvailableSourceTypes")),
        GLib.VariantType("(v)"), Gio.DBusCallFlags.NONE, 5_000, None)
    sources = unwrap(reply.unpack()[0])
    return bool(type(sources) is int and sources & 1)


def portal_supports_persistence():
    """Check the desktop ScreenCast API version without requesting any frames."""
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    reply = bus.call_sync(
        SERVICE, DESKTOP, "org.freedesktop.DBus.Properties", "Get",
        GLib.Variant("(ss)", (SCREENCAST, "version")),
        GLib.VariantType("(v)"), Gio.DBusCallFlags.NONE, 5_000, None)
    version = unwrap(reply.unpack()[0])
    return type(version) is int and version >= 4
