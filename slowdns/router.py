#!/usr/bin/env python3
"""Route SlowDNS (dnstt) UDP queries to the server instance for their domain.

Juga menjawab query NS/SOA untuk domain tunnel secara otoritatif agar resolver
publik/ISP (mis. DNS 112.215.198.254) mau meneruskan query TXT tunnel.
"""
import asyncio
import socket
import struct

LISTEN = ("0.0.0.0", 5333)
UPSTREAMS = (
    (("dns", "id", "dendikusnandi", "my", "id"), ("127.0.0.1", 5301)),
    (("dns", "id", "dendikusnandi", "tech"), ("127.0.0.1", 5300)),
)
DEFAULT = ("127.0.0.1", 5300)
TIMEOUT = 2.0
QTYPES = {1: "A", 2: "NS", 5: "CNAME", 6: "SOA", 10: "NULL", 12: "PTR", 15: "MX", 16: "TXT", 28: "AAAA", 33: "SRV", 255: "ANY"}


def parse_query(data: bytes):
    if len(data) < 12:
        return None, None, 0
    labels = []
    i = 12
    while i < len(data):
        n = data[i]
        if n == 0:
            i += 1
            break
        if n & 0xC0 or i + 1 + n > len(data):
            return None, None, 0
        labels.append(data[i + 1:i + 1 + n].decode("ascii", "replace").lower())
        i += 1 + n
    else:
        return None, None, 0
    if i + 4 > len(data):
        return None, None, 0
    qtype = int.from_bytes(data[i:i + 2], "big")
    return tuple(labels), qtype, i + 4


def pick(labels):
    if labels:
        for suffix, target in UPSTREAMS:
            if labels[-len(suffix):] == suffix:
                return target
    return DEFAULT


def enc_name(labels) -> bytes:
    out = b""
    for label in labels:
        raw = label.encode("ascii", "replace")
        out += bytes([len(raw)]) + raw
    return out + b"\x00"


def extract_opt(data: bytes, qend: int) -> bytes:
    """Ambil record OPT (EDNS0) dari additional query bila ada."""
    rest = data[qend:]
    idx = rest.find(b"\x00\x00\x29")
    if idx == -1:
        return b""
    opt = rest[idx:]
    if len(opt) < 11:
        return b""
    rdlen = int.from_bytes(opt[9:11], "big")
    return opt[:11 + rdlen] if len(opt) >= 11 + rdlen else b""


def synthesize_apex(data: bytes, labels, qtype: int, qend: int):
    """Jawab NS/SOA untuk apex domain tunnel dengan AA=1, NOERROR."""
    if labels is None or qtype not in (2, 6):
        return None
    if not any(labels == suffix for suffix, _ in UPSTREAMS):
        return None
    ns_labels = labels[1:]
    ns_data = enc_name(ns_labels)
    if qtype == 2:
        rdata = ns_data
    else:
        rdata = ns_data + enc_name(("hostmaster",) + ns_labels) + struct.pack(">IIIII", 2026122801, 3600, 600, 86400, 300)
    rd = (data[2] & 0x01) << 8
    flags = 0x8400 | rd
    opt = extract_opt(data, qend)
    header = data[:2] + struct.pack(">HHHHH", flags, 1, 1, 0, 1 if opt else 0)
    question = data[12:qend]
    answer = b"\xc0\x0c" + struct.pack(">HHIH", qtype, 1, 300, len(rdata)) + rdata
    return header + question + answer + opt


def strip_edns(data: bytes, qend: int, has_opt: bool):
    """Buang record OPT dari query (dnstt-server tidak menjawab query ber-EDNS)."""
    if not has_opt or qend <= 12:
        return data
    arcount = int.from_bytes(data[10:12], "big")
    header = data[:10] + struct.pack(">H", max(0, arcount - 1))
    return header + data[12:qend]


def append_edns(resp: bytes) -> bytes:
    """Tambahkan OPT kosong ke respons bila belum ada."""
    if len(resp) < 12 or int.from_bytes(resp[10:12], "big") > 0:
        return resp
    header = resp[:10] + struct.pack(">H", 1)
    return header + resp[12:] + b"\x00\x00\x29\x04\xd0\x00\x00\x00\x00\x00\x00"


class Router(asyncio.DatagramProtocol):
    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        asyncio.get_running_loop().create_task(self.forward(data, addr))

    async def forward(self, data, addr):
        loop = asyncio.get_running_loop()
        labels, qtype, qend = parse_query(data)
        qname = ".".join(labels) if labels else "<unparsed>"
        target = pick(labels)
        qt = QTYPES.get(qtype, str(qtype))
        reply = synthesize_apex(data, labels, qtype, qend)
        if reply is not None:
            self.transport.sendto(reply, addr)
            print(f"dns SYNTH in={addr[0]}:{addr[1]} qtype={qt} qname={qname} len={len(reply)}", flush=True)
            return
        has_opt = bool(extract_opt(data, qend)) if qend else False
        clean = strip_edns(data, qend, has_opt)
        up = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        up.setblocking(False)
        try:
            up.connect(target)
            await loop.sock_sendall(up, clean)
            resp = await asyncio.wait_for(loop.sock_recv(up, 65535), TIMEOUT)
            if has_opt:
                resp = append_edns(resp)
            self.transport.sendto(resp, addr)
            rcode = resp[3] & 0x0F if len(resp) >= 4 else -1
            print(f"dns in={addr[0]}:{addr[1]} out=127.0.0.1:{target[1]} qtype={qt} rcode={rcode} len={len(resp)} qname={qname}", flush=True)
        except Exception as e:
            print(f"dns FAIL in={addr[0]}:{addr[1]} out=127.0.0.1:{target[1]} qtype={qt} err={type(e).__name__} qname={qname}", flush=True)
        finally:
            up.close()


async def main():
    loop = asyncio.get_running_loop()
    await loop.create_datagram_endpoint(Router, local_addr=LISTEN)
    await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
