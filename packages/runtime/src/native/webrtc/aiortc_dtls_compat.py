"""OpenSSL 4 post-quantum DTLS handshake compatibility for aiortc 1.15.

aiortc 1.15 reads at most 1500 bytes from its DTLS memory BIO. OpenSSL 4.x
can emit a ClientHello larger than that (post-quantum key shares), truncating
the handshake. Read up to one full DTLS record (16384 bytes) and preserve the
reviewed library's transmit counters. Unknown transport layouts fail closed.
"""
import re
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


def local_video_sdp(sdp):
    """Project our own aiortc certificate to the single SHA-256 wire profile.

    aiortc describes the same local certificate with three digests. Never
    apply this to a remote offer or answer. Their checks stay strict.
    """
    lines = sdp.splitlines()
    declared = [line for line in lines if line.lower().startswith("a=fingerprint:")]
    for line in declared:
        if not any(re.fullmatch(rf"a=fingerprint:sha-{bits} (?:[0-9A-Fa-f]{{2}}:){{{bits // 8 - 1}}}[0-9A-Fa-f]{{2}}", line)
                   for bits in (256, 384, 512)):
            raise ValueError("invalid_local_fingerprint")
    if len({line.split()[0] for line in declared}) != len(declared) or not any(
            line.startswith("a=fingerprint:sha-256 ") for line in declared):
        raise ValueError("ambiguous_local_fingerprint")
    return "\r\n".join(line for line in lines if not line.startswith(
        ("a=fingerprint:sha-384 ", "a=fingerprint:sha-512 "))) + "\r\n"
