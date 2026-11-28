"""Session-bound, bounded viewer liveness for the localhost WebRTC proof.

No network, OS input or capture permissions are handled here. Every
renewal must prove possession of the same per-attempt session identifier;
an old browser can never keep alive or stop a newer viewer by mistake.
"""
import asyncio
import re
import secrets
import time

SESSION_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{32,128}\Z")
IDLE_SECONDS = 45
NEGOTIATION_SECONDS = 64  # 45s portal picker plus bounded video negotiation


def valid_session_id(value):
    return type(value) is str and SESSION_ID_PATTERN.fullmatch(value) is not None


class ViewerLease:
    def __init__(self, session_id, *, clock=time.monotonic,
                 idle_seconds=IDLE_SECONDS, max_seconds=None):
        if not valid_session_id(session_id):
            raise ValueError("Invalid viewer session identifier")
        if idle_seconds <= 0 or (max_seconds is not None and max_seconds <= idle_seconds):
            raise ValueError("Invalid viewer lifetime limits")
        self.id = session_id
        self.clock = clock
        self.born = clock()
        self.last_seen = self.born
        self.idle_seconds = idle_seconds
        self.max_seconds = max_seconds
        self.revoked = False

    def remaining(self):
        if self.revoked:
            return 0
        deadline = self.last_seen + self.idle_seconds
        # Only explicit test/policy callers may supply a total lifetime.
        # The shipped native viewer has a renewable idle lease, not an
        # absolute duration cap.
        if self.max_seconds is not None:
            deadline = min(deadline, self.born + self.max_seconds)
        return max(0, deadline - self.clock())

    def owns(self, session_id):
        # Owner may Stop even when the lease expired but its expiry task
        # has not yet closed the media pipeline.
        return (valid_session_id(session_id) and
                secrets.compare_digest(self.id, session_id))

    def matches(self, session_id):
        return self.owns(session_id) and self.remaining() > 0

    def heartbeat(self, session_id):
        if not self.matches(session_id):
            return False
        self.last_seen = self.clock()
        return True

    def activate(self, session_id, idle_seconds=IDLE_SECONDS):
        """Move a consent-pending lease to the shorter active idle deadline.

        Revoked or expired consent cannot be activated afterwards.
        An explicitly supplied total lifetime remains anchored to the offer.
        """
        if idle_seconds <= 0 or (self.max_seconds is not None and idle_seconds >= self.max_seconds):
            raise ValueError("Invalid active viewer idle limit")
        if not self.matches(session_id):
            return False
        self.last_seen = self.clock()
        self.idle_seconds = idle_seconds
        return True

    def revoke(self):
        self.revoked = True

class NativeStopFence:
    """Track one cleanup receipt. A failed cleanup requires worker exit."""
    def __init__(self):
        self.sid = None
        self.receipt = None

    @property
    def blocked(self):
        return self.receipt is not None

    async def wait(self, sid):
        if self.receipt is None or (sid is not None and sid != self.sid):
            return False
        return await asyncio.shield(self.receipt)

    def begin(self, sid):
        self.sid = sid
        self.receipt = asyncio.get_running_loop().create_future()

    async def close(self, native, peer, bridge, grant):
        failure = None
        # Always attempt every independent resource, even if a previous
        # close raises or cleanup is cancelled. Never report a false receipt.
        for resource, asynchronous in ((native, False), (peer, True),
                                       (bridge, False), (grant, True)):
            if resource is None:
                continue
            try:
                if asynchronous:
                    await resource.close()
                else:
                    resource.close()
            except BaseException as error:
                if failure is None:
                    failure = error
        self.receipt.set_result(failure is None)
        if failure is not None:
            raise failure
        self.receipt = None
        self.sid = None
