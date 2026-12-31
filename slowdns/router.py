#!/usr/bin/env python3
"""Router SlowDNS (dnstt) UDP port 53 -> dnstt-server sesuai domain tunnel.

Fitur utama:
- Langsung bind ke UDP 53 (tanpa iptables REDIRECT, jadi hemat conntrack).
- Dua tier MTU per domain: 512 dan 1232 byte. Klien/resolver yang hanya
  mengiklankan EDNS 512 (mis. HTTP Custom di jaringan operator) diarahkan ke
  instance MTU 512 agar respons tidak terpotong; klien dengan EDNS >= 1232
  diarahkan ke instance MTU 1232 agar lebih cepat.
- Menjawab semua tipe query di apex domain tunnel secara otoritatif (AA=1):
  NS, SOA, A (IP publik VPS), AAAA (bila ada IPv6), ANY, dan NODATA untuk
  tipe lain (TXT, CAA, MX, SRV, CNAME, HTTPS/SVCB, dll) agar resolver ISP
  mau meneruskan query TXT tunnel. AXFR/IXFR dijawab REFUSED.
- Domain random dari generator (dns.free-XXXXX.<zone>) dilayani otomatis:
  dnstt-server khusus domain tersebut dijalankan saat pertama dipakai, lalu
  dihentikan lagi setelah tidak aktif.
"""
import asyncio
import ipaddress
import os
import re
import signal
import socket
import struct
import subprocess
import time

LISTEN = ("0.0.0.0", int(os.environ.get("SLOWDNS_LISTEN_PORT", "53")))
DOMAINS_FILE = os.environ.get("SLOWDNS_DOMAINS_FILE", "/etc/slowdns/router-domains.conf")
RANDOM_STATE_FILE = os.environ.get("SLOWDNS_RANDOM_STATE", "/etc/xray/random-subdomain.env")
DNSTT_SERVER = os.environ.get("SLOWDNS_DNSTT_SERVER", "/etc/slowdns/dnstt-server")
DNSTT_PRIVKEY = os.environ.get("SLOWDNS_PRIVKEY", "/etc/slowdns/server.key")
DYNAMIC_UPSTREAM = os.environ.get("SLOWDNS_UPSTREAM", "127.0.0.1:2210")
DYNAMIC_BASE_PORT = int(os.environ.get("SLOWDNS_DYNAMIC_PORT_BASE", "5400"))
DYNAMIC_MAX = int(os.environ.get("SLOWDNS_DYNAMIC_MAX", "32"))
DYNAMIC_IDLE = float(os.environ.get("SLOWDNS_DYNAMIC_IDLE", "600"))
RANDOM_LABEL_RE = re.compile(r"^free-\d{1,5}$")
TIER_LOW = 512
TIER_HIGH = 1232
EDNS_MAX = 4096
TIMEOUT = 2.0
APEX_TTL = 300
SOA_SERIAL = 2026122801
REFUSED_QTYPES = {251, 252}  # IXFR, AXFR
QTYPES = {
    1: "A", 2: "NS", 5: "CNAME", 6: "SOA", 10: "NULL", 12: "PTR", 15: "MX", 16: "TXT",
    28: "AAAA", 33: "SRV", 41: "OPT", 64: "SVCB", 65: "HTTPS", 255: "ANY", 257: "CAA",
    251: "IXFR", 252: "AXFR",
}
PUBLIC_IP_FILE = os.environ.get("SLOWDNS_PUBLIC_IP_FILE", "/etc/slowdns/public-ip")
PUBLIC_IP6_FILE = os.environ.get("SLOWDNS_PUBLIC_IPV6_FILE", "/etc/slowdns/public-ipv6")

# (suffix domain, (port rendah, port tinggi))
BUILTIN_UPSTREAMS = (
    (("ns", "id", "dendikusnandi", "my", "id"), (5301, 5311)),
    (("ns", "id", "dendikusnandi", "tech"), (5300, 5310)),
)
DEFAULT = (5300, 5310)


def _valid_ip(value: str, version: int):
    try:
        addr = ipaddress.ip_address(value.strip())
    except ValueError:
        return None
    if version == 4 and isinstance(addr, ipaddress.IPv4Address):
        return str(addr)
    if version == 6 and isinstance(addr, ipaddress.IPv6Address):
        return str(addr)
    return None


def _ip_from_source(env_name: str, path: str, version: int):
    from_env = _valid_ip(os.environ.get(env_name, ""), version)
    if from_env:
        return from_env
    try:
        with open(path, encoding="utf-8") as fh:
            for raw in fh:
                ip = _valid_ip(raw, version)
                if ip:
                    return ip
    except OSError:
        pass
    return None


def _ip_from_route(version: int):
    family = socket.AF_INET if version == 4 else socket.AF_INET6
    target = ("1.1.1.1", 53) if version == 4 else ("2606:4700:4700::1111", 53)
    probe = socket.socket(family, socket.SOCK_DGRAM)
    try:
        probe.connect(target)
        ip = _valid_ip(probe.getsockname()[0], version)
    except OSError:
        return None
    finally:
        probe.close()
    if not ip or not ipaddress.ip_address(ip).is_global:
        return None
    return ip


def detect_public_ip(version: int = 4):
    """IP publik VPS untuk jawaban A/AAAA apex: env -> file -> rute lokal."""
    if version == 4:
        ip = _ip_from_source("SLOWDNS_PUBLIC_IP", PUBLIC_IP_FILE, 4)
    else:
        ip = _ip_from_source("SLOWDNS_PUBLIC_IPV6", PUBLIC_IP6_FILE, 6)
    return ip or _ip_from_route(version)


PUBLIC_IP = detect_public_ip(4)
PUBLIC_IPV6 = detect_public_ip(6)


def detect_random_zone() -> str:
    zone = os.environ.get("SLOWDNS_RANDOM_ZONE", "").strip(".").lower()
    if zone:
        return zone
    try:
        with open(RANDOM_STATE_FILE, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if line.startswith("RANDOM_SUBDOMAIN_ZONE="):
                    value = line.split("=", 1)[1].strip().strip("\"'").strip(".").lower()
                    if value:
                        return value
    except OSError:
        pass
    return "dendikusnandi.my.id"


RANDOM_ZONE = detect_random_zone()
RANDOM_ZONE_LABELS = tuple(RANDOM_ZONE.split("."))


def load_upstreams():
    rows = []
    try:
        with open(DOMAINS_FILE, encoding="utf-8") as fh:
            for raw in fh:
                line = raw.split("#", 1)[0].strip()
                if not line:
                    continue
                try:
                    domain, low, high = line.split()
                except ValueError:
                    continue
                labels = tuple(domain.lower().rstrip(".").split("."))
                if labels and low.isdigit() and high.isdigit():
                    rows.append((labels, (int(low), int(high))))
    except OSError:
        pass
    return tuple(rows) if rows else BUILTIN_UPSTREAMS


UPSTREAMS = load_upstreams()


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


def match_random_domain(labels):
    """Kembalikan label domain dns.free-XXXXX.<zone> bila qname memakai NS random."""
    tail_len = 2 + len(RANDOM_ZONE_LABELS)
    if not labels or len(labels) < tail_len:
        return None
    tail = tuple(labels[-tail_len:])
    if tail[0] == "dns" and RANDOM_LABEL_RE.match(tail[1]) and tail[2:] == RANDOM_ZONE_LABELS:
        return tail
    return None


def resolve_upstream(labels):
    """Kembalikan (port_low, port_high, dynamic_domain) untuk domain pada qname."""
    if labels:
        for suffix, ports in UPSTREAMS:
            if len(labels) >= len(suffix) and labels[-len(suffix):] == suffix:
                return ports[0], ports[1], None
    dyn = match_random_domain(labels) if labels else None
    if dyn is not None:
        return None, None, ".".join(dyn)
    return DEFAULT[0], DEFAULT[1], None


def is_tunnel_apex(labels) -> bool:
    if any(labels == suffix for suffix, _ in UPSTREAMS):
        return True
    dyn = match_random_domain(labels)
    return dyn is not None and tuple(labels) == dyn


def enc_name(labels) -> bytes:
    out = b""
    for label in labels:
        raw = label.encode("ascii", "replace")
        out += bytes([len(raw)]) + raw
    return out + b"\x00"


def find_opt(data: bytes, start_at: int):
    """Cari record OPT (EDNS0) mulai dari offset start_at -> (awal, akhir, size) atau None."""
    rest = data[start_at:]
    idx = rest.find(b"\x00\x00\x29")
    if idx == -1:
        return None
    start = start_at + idx
    opt = data[start:]
    if len(opt) < 11:
        return None
    rdlen = int.from_bytes(opt[9:11], "big")
    if len(opt) < 11 + rdlen:
        return None
    size = int.from_bytes(opt[3:5], "big")
    return start, start + 11 + rdlen, size


def extract_opt(data: bytes, qend: int) -> bytes:
    """Ambil record OPT (EDNS0) dari additional query bila ada."""
    opt = find_opt(data, qend)
    if opt is None:
        return b""
    return data[opt[0]:opt[1]]


def apex_soa_rdata(ns_labels) -> bytes:
    return (
        enc_name(ns_labels)
        + enc_name(("hostmaster",) + ns_labels)
        + struct.pack(">IIIII", SOA_SERIAL, 3600, 600, 86400, APEX_TTL)
    )


def apex_records(labels, qtype: int):
    """Daftar (rtype, rdata) untuk apex; None berarti query ditolak (REFUSED)."""
    if qtype in REFUSED_QTYPES:
        return None
    ns_labels = labels[1:] if len(labels) > 1 else labels
    records = []
    if qtype == 2:
        records.append((2, enc_name(ns_labels)))
    elif qtype == 6:
        records.append((6, apex_soa_rdata(ns_labels)))
    elif qtype == 1:
        if PUBLIC_IP:
            records.append((1, socket.inet_pton(socket.AF_INET, PUBLIC_IP)))
    elif qtype == 28:
        if PUBLIC_IPV6:
            records.append((28, socket.inet_pton(socket.AF_INET6, PUBLIC_IPV6)))
    elif qtype == 255:
        records.append((2, enc_name(ns_labels)))
        records.append((6, apex_soa_rdata(ns_labels)))
        if PUBLIC_IP:
            records.append((1, socket.inet_pton(socket.AF_INET, PUBLIC_IP)))
        if PUBLIC_IPV6:
            records.append((28, socket.inet_pton(socket.AF_INET6, PUBLIC_IPV6)))
    return records


def build_dns_reply(data: bytes, labels, qend: int, answers, rcode: int = 0, authority=None) -> bytes:
    rd = (data[2] & 0x01) << 8
    flags = 0x8400 | rd | (rcode & 0x0F)
    opt = extract_opt(data, qend)
    answer_bytes = b""
    for rtype, rdata in answers:
        answer_bytes += b"\xc0\x0c" + struct.pack(">HHIH", rtype, 1, APEX_TTL, len(rdata)) + rdata
    auth_bytes = b""
    if authority is not None:
        auth_type, auth_rdata = authority
        auth_bytes += enc_name(labels) + struct.pack(">HHIH", auth_type, 1, APEX_TTL, len(auth_rdata)) + auth_rdata
    header = data[:2] + struct.pack(
        ">HHHHH",
        flags,
        1,
        len(answers),
        1 if authority is not None else 0,
        1 if opt else 0,
    )
    return header + data[12:qend] + answer_bytes + auth_bytes + opt


def synthesize_apex(data: bytes, labels, qtype: int, qend: int):
    """Jawab semua tipe query apex domain tunnel secara otoritatif (AA=1)."""
    if labels is None or not is_tunnel_apex(labels):
        return None
    records = apex_records(labels, qtype)
    if records is None:
        return build_dns_reply(data, labels, qend, [], rcode=5)
    authority = None
    if not records and qtype not in (6, 255):
        ns_labels = labels[1:] if len(labels) > 1 else labels
        authority = (6, apex_soa_rdata(ns_labels))
    return build_dns_reply(data, labels, qend, records, authority=authority)


def select_tier(client_size: int, client_has_opt: bool):
    """Pilih tier berdasarkan ukuran EDNS yang diiklankan klien."""
    if client_has_opt and client_size >= TIER_HIGH:
        return "high", TIER_HIGH
    return "low", TIER_LOW


def prepare_query(data: bytes, qend: int, min_edns: int):
    """Pastikan query membawa EDNS >= min_edns (syarat dnstt-server sesuai MTU).

    Mengembalikan (query_untuk_server, ukuran_edns_klien, edns_klien_ada).
    """
    if qend <= 12:
        return data, 0, False
    opt = find_opt(data, qend)
    if opt is None:
        arcount = int.from_bytes(data[10:12], "big")
        header = data[:10] + struct.pack(">H", arcount + 1)
        bare = b"\x00\x00\x29" + struct.pack(">HIH", min_edns, 0, 0)
        return header + data[12:] + bare, 0, False
    start, _end, size = opt
    if size < min_edns:
        patched = data[:start + 3] + struct.pack(">H", min_edns) + data[start + 5:]
        return patched, size, True
    return data, size, True


def find_opt_resp(resp: bytes):
    """Cari record OPT di akhir respons (OPT selalu record terakhir, tanpa data)."""
    idx = resp.rfind(b"\x00\x00\x29")
    while idx != -1:
        start = idx
        opt = resp[start:]
        if len(opt) >= 11 and len(opt) == 11 + int.from_bytes(opt[9:11], "big"):
            return start, len(resp), int.from_bytes(opt[3:5], "big")
        idx = resp.rfind(b"\x00\x00\x29", 0, idx)
    return None


def finish_response(resp: bytes, client_size: int, client_has_opt: bool) -> bytes:
    """Samakan OPT pada respons dengan permintaan klien."""
    if len(resp) < 12:
        return resp
    opt = find_opt_resp(resp)
    if client_has_opt:
        size = client_size if 512 <= client_size <= EDNS_MAX else TIER_LOW
        if opt is not None:
            start = opt[0]
            return resp[:start + 3] + struct.pack(">H", size) + resp[start + 5:]
        arcount = int.from_bytes(resp[10:12], "big")
        header = resp[:10] + struct.pack(">H", arcount + 1)
        bare = b"\x00\x00\x29" + struct.pack(">HIH", size, 0, 0)
        return header + resp[12:] + bare
    if opt is not None:
        start, end, _size = opt
        arcount = int.from_bytes(resp[10:12], "big")
        header = resp[:10] + struct.pack(">H", max(0, arcount - 1))
        return header + resp[12:start] + resp[end:]
    return resp


def client_limit(client_size: int, client_has_opt: bool) -> int:
    if not client_has_opt:
        return TIER_LOW
    return min(EDNS_MAX, max(TIER_LOW, client_size))


class DynamicManager:
    """Kelola instance dnstt-server per (domain random, tier) secara lazy."""

    def __init__(self):
        self.servers = {}
        self.used_ports = set()
        self.lock = asyncio.Lock()
        self.next_port = DYNAMIC_BASE_PORT

    @staticmethod
    def _port_bindable(port: int) -> bool:
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False
        finally:
            probe.close()

    def _alloc_port(self):
        for _ in range(DYNAMIC_MAX):
            port = self.next_port
            self.next_port += 1
            if self.next_port > DYNAMIC_BASE_PORT + DYNAMIC_MAX - 1:
                self.next_port = DYNAMIC_BASE_PORT
            if port not in self.used_ports and self._port_bindable(port):
                self.used_ports.add(port)
                return port
        return None

    def _stop(self, key):
        ent = self.servers.pop(key, None)
        if not ent:
            return
        self.used_ports.discard(ent["port"])
        proc = ent["proc"]
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    async def ensure(self, domain: str, tier: str):
        key = (domain, tier)
        async with self.lock:
            ent = self.servers.get(key)
            if ent is not None and ent["proc"].poll() is None:
                ent["last"] = time.monotonic()
                return ent["port"]
            if ent is not None:
                self._stop(key)
            if len(self.servers) >= DYNAMIC_MAX:
                victim = min(self.servers, key=lambda k: self.servers[k]["last"])
                print(f"dyn EVICT domain={victim[0]} tier={victim[1]}", flush=True)
                self._stop(victim)
            port = self._alloc_port()
            if port is None:
                print(f"dyn FULL domain={domain} tier={tier}", flush=True)
                return None
            mtu = TIER_LOW if tier == "low" else TIER_HIGH
            try:
                proc = subprocess.Popen(
                    [
                        DNSTT_SERVER, "-udp", f"127.0.0.1:{port}", "-mtu", str(mtu),
                        "-privkey-file", DNSTT_PRIVKEY, domain, DYNAMIC_UPSTREAM,
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            except OSError as e:
                self.used_ports.discard(port)
                print(f"dyn SPAWN-FAIL domain={domain} tier={tier} err={e}", flush=True)
                return None
            self.servers[key] = {"proc": proc, "port": port, "last": time.monotonic()}
            await asyncio.sleep(0.15)
            if proc.poll() is not None:
                self._stop(key)
                print(f"dyn EXIT domain={domain} tier={tier} rc={proc.returncode}", flush=True)
                return None
            print(f"dyn START domain={domain} tier={tier} port={port} pid={proc.pid}", flush=True)
            return port

    async def sweep(self):
        while True:
            await asyncio.sleep(30)
            now = time.monotonic()
            async with self.lock:
                stale = [k for k, v in self.servers.items() if now - v["last"] > DYNAMIC_IDLE]
                for key in stale:
                    print(f"dyn STOP-IDLE domain={key[0]} tier={key[1]}", flush=True)
                    self._stop(key)

    def stop_all(self):
        for key in list(self.servers):
            self._stop(key)


DYNAMIC = DynamicManager()


class Router(asyncio.DatagramProtocol):
    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        asyncio.get_running_loop().create_task(self.forward(data, addr))

    async def forward(self, data, addr):
        loop = asyncio.get_running_loop()
        labels, qtype, qend = parse_query(data)
        qname = ".".join(labels) if labels else "<unparsed>"
        low_port, high_port, dyn_domain = resolve_upstream(labels)
        qt = QTYPES.get(qtype, str(qtype))
        reply = synthesize_apex(data, labels, qtype, qend)
        if reply is not None:
            self.transport.sendto(reply, addr)
            print(f"dns SYNTH in={addr[0]}:{addr[1]} qtype={qt} qname={qname} len={len(reply)}", flush=True)
            return
        orig = find_opt(data, qend)
        orig_size = orig[2] if orig else 0
        orig_has_opt = orig is not None
        tier, min_edns = select_tier(orig_size, orig_has_opt)
        if dyn_domain is not None:
            target_port = await DYNAMIC.ensure(dyn_domain, tier)
            if target_port is None:
                print(
                    f"dns FAIL in={addr[0]}:{addr[1]} out=dyn tier={tier} edns={orig_size} "
                    f"qtype={qt} err=DynamicSpawnFailed qname={qname}",
                    flush=True,
                )
                return
        else:
            target_port = high_port if tier == "high" else low_port
        target = ("127.0.0.1", target_port)
        clean, client_size, client_has_opt = prepare_query(data, qend, min_edns)
        up = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        up.setblocking(False)
        try:
            up.connect(target)
            await loop.sock_sendall(up, clean)
            resp = await asyncio.wait_for(loop.sock_recv(up, 65535), TIMEOUT)
            resp = finish_response(resp, client_size, client_has_opt)
            self.transport.sendto(resp, addr)
            rcode = resp[3] & 0x0F if len(resp) >= 4 else -1
            limit = client_limit(client_size, client_has_opt)
            warn = " OVERSIZE" if len(resp) > limit else ""
            dyn_tag = f" domain={dyn_domain}" if dyn_domain else ""
            print(
                f"dns in={addr[0]}:{addr[1]} out=127.0.0.1:{target[1]} tier={tier}{dyn_tag} edns={orig_size} "
                f"qtype={qt} rcode={rcode} len={len(resp)}{warn} qname={qname}",
                flush=True,
            )
        except Exception as e:
            print(
                f"dns FAIL in={addr[0]}:{addr[1]} out=127.0.0.1:{target[1]} tier={tier} edns={orig_size} "
                f"qtype={qt} err={type(e).__name__} qname={qname}",
                flush=True,
            )
        finally:
            up.close()


def bind_socket():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(LISTEN)
    return sock


async def main():
    loop = asyncio.get_running_loop()
    sock = bind_socket()
    transport, _protocol = await loop.create_datagram_endpoint(Router, sock=sock)
    print(
        f"router start listen={LISTEN[0]}:{LISTEN[1]} apex_a={PUBLIC_IP or '-'} apex_aaaa={PUBLIC_IPV6 or '-'}",
        flush=True,
    )
    sweeper = asyncio.create_task(DYNAMIC.sweep())
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            pass
    try:
        await stop.wait()
    finally:
        sweeper.cancel()
        DYNAMIC.stop_all()
        transport.close()


if __name__ == "__main__":
    asyncio.run(main())
