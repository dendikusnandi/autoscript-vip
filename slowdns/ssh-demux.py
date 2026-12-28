#!/usr/bin/env python3
"""Demuxer target SSH SlowDNS.

Koneksi polos (SSH-...) -> OpenSSH 127.0.0.1:22.
Koneksi TLS (SSH SSL / setelan port 443) -> HAProxy loopback 127.0.0.1:2443
yang membuka TLS lalu meneruskan ke Dropbear 127.0.0.1:109.
"""
import asyncio

LISTEN = ("127.0.0.1", 2210)
PLAIN = ("127.0.0.1", 22)
TLS = ("127.0.0.1", 2443)
PEEK_TIMEOUT = 2.0


async def pipe(reader, writer):
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def handle(cr, cw):
    first = b""
    try:
        first = await asyncio.wait_for(cr.read(1), PEEK_TIMEOUT)
    except Exception:
        first = b""
    target = TLS if first[:1] == b"\x16" else PLAIN
    try:
        sr, sw = await asyncio.open_connection(*target)
    except Exception:
        print(f"demux FAIL target={target}", flush=True)
        cw.close()
        return
    if first:
        sw.write(first)
        await sw.drain()
    print(f"demux in -> {target[0]}:{target[1]} ({'tls' if target is TLS else 'plain'})", flush=True)
    await asyncio.gather(pipe(cr, sw), pipe(sr, cw))


async def main():
    server = await asyncio.start_server(handle, LISTEN[0], LISTEN[1], reuse_address=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
