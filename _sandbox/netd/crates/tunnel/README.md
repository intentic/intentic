# tunnel

The ingress tunnel's wire as both of its ends speak it: the edge that holds a sandbox's tunnels and the netd that dials them, with one byte stream per exchange carrying plain HTTP/1.1.

[netd](../netd) dials and serves the streams, and [the edge](../../../../_platform/ingress) opens them. A connected computer's uplink uses the same carrier.

## Rules

- There are two carriers: one QUIC connection where the edge says it serves one, and two WebSockets at `/tunnel/v2` carrying yamux. The WebSockets carry everything while QUIC is not held.
- Large transfers use the second WebSocket, `bulk`, so a keystroke never waits behind one.
- A sandbox's tunnel has one holder. The instance and host a netd sends on every dial, and the close codes (displaced, held elsewhere, deleted), keep two copies of one sandbox from trading it.
- netd pings, and both ends drop a peer that stays silent too long.
- Both ends update at different times, so neither may stop understanding what the other's older version sends.

## Key files

- [src/tunnel.blood](src/tunnel.blood): headers, close codes and timings.
- [src/wire.blood](src/wire.blood): how a stream starts, and who it is for.
- [src/carrier.blood](src/carrier.blood): the tunnel over a WebSocket.
- [src/quic.blood](src/quic.blood): the tunnel over QUIC.
- [src/bulk.blood](src/bulk.blood): which socket an exchange takes.
- [src/identity.blood](src/identity.blood): who dialled, and whether they still hear.

## Commands

```sh
blood test _sandbox/netd/crates/tunnel
```
