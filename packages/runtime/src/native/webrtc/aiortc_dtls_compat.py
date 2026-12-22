"""OpenSSL 4 post-quantum DTLS handshake compatibility for aiortc 1.15.

aiortc 1.15 reads at most 1500 bytes from its DTLS memory BIO. OpenSSL 4.x
can emit a ClientHello larger than that (post-quantum key shares), truncating
the handshake. Read up to one full DTLS record (16384 bytes) and preserve the
reviewed library's transmit counters. Unknown transport layouts fail closed.
"""
from OpenSSL import SSL
from aiortc.rtcdtlstransport import RTCDtlsTransport


def install_aiortc_dtls_bio_compat():
    existing = getattr(RTCDtlsTransport, "_write_ssl", None)
    if getattr(existing, "_remcp_dtls_bio_compat", False):
        return
    if existing is None or not callable(existing):
        raise RuntimeError("aiortc DTLS transport layout unverified")

    async def _write_ssl(self):
        try:
            data = self._ssl.bio_read(16384)
        except SSL.Error:
            data = b""
        if data:
            await self.transport._send(data)
            for attr, delta in (("_RTCDtlsTransport__tx_bytes", len(data)),
                                ("_RTCDtlsTransport__tx_packets", 1)):
                current = getattr(self, attr, None)
                if isinstance(current, int):
                    setattr(self, attr, current + delta)
    _write_ssl._remcp_dtls_bio_compat = True
    RTCDtlsTransport._write_ssl = _write_ssl


install_aiortc_dtls_bio_compat()
