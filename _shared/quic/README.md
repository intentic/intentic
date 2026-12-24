# quic

QUIC for the Blood code in this repository, client and server, with HTTP/3 and WebTransport on it: what netd's tunnel to the edge and a browser's requests to the edge run over.

It is [ngtcp2](https://github.com/ngtcp2/ngtcp2)
over [awslc](../awslc), whose TLS configurations it takes, so a QUIC handshake trusts, checks and presents exactly what a TCP
one does and offers X25519MLKEM768 first. The HTTP/3 is Blood code.

- `quic.Endpoint` is every connection of one UDP socket, without the socket: packets and times go in, packets and events come
  out. It opens no socket and reads no clock, so any event loop can drive it, and a test can drive both ends through
  a bad network.
- A stream takes what there is room for and gives what has come. A writer waits for its peer to read, a reader that stops
  reading stops the writer, and an event says when to go on. The room follows the path's congestion window, so a slow peer
  costs little memory.
- An endpoint has limits (`quic.Limits`): connections, handshakes under way and bytes. Past the handshakes a client proves its
  address first (Retry), past the connections it is refused, and near the bytes everybody buffers less.
- `quic.h3.Server` reads requests and writes answers as streams of head, body and trailers, and holds WebTransport sessions.
  It follows draft 2 of WebTransport, which Chromium speaks.
- `quic.udp` sends and receives in batches, with the kernel cutting and joining packets where it can (GSO and GRO).
  `quic.Driver` is one endpoint on one socket with a loop of its own, for tests and tools.
- Only Linux is built, where netd and the edge run: x64 and arm64, glibc and musl.
- ngtcp2 ends the process when time goes back or a limit is misused. The shim checks every argument first, and never gives it
  an earlier time than the last.

## Key files

- [src/endpoint.blood](src/endpoint.blood) and [src/streams.blood](src/streams.blood) — connections, and their streams and datagrams.
- [src/types.blood](src/types.blood) — settings, limits, events, and why a connection ended.
- [src/h3/server.blood](src/h3/server.blood) — HTTP/3's connections and control streams; [exchange.blood](src/h3/exchange.blood) requests and answers,
  [session.blood](src/h3/session.blood) WebTransport, [fields.blood](src/h3/fields.blood) what makes a request.
- [src/world_tests.blood](src/world_tests.blood) — the network and the clock the tests run on.
- [shim/quic.h](shim/quic.h) — the C side: what each function takes and refuses.
- [build.sh](build.sh) — ngtcp2 as a static library per target, from the source archive `_tools/blood/pins.env` pins.
- [tests/identity/make.sh](tests/identity/make.sh) — makes the tests' certificates.

## Commands

```sh
_shared/quic/build.sh linux-x64
blood test _shared/quic
```
