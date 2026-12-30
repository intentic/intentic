# cast-rtc

castd's side of a viewer's peer connection: one UDP port for every viewer, and each viewer's stream on the channels and the video track its browser offers.

It runs on [_shared/rtc](../../../../_shared/rtc), which has the protocols.

- `cast.rtc.Host` is the port. The server gives it datagrams, messages for a peer and the time, and takes datagrams, events
  and lines for the log. It opens no socket, so the server's own event loop drives it.
- A datagram finds its peer by what it proves: a check by the name in it, and everything else by the address a peer has been checked
  from. So nobody takes over a peer's address by sending from it.
- With full ICE (remoted) the port asks every STUN server at once which address it has outside, up to three times each. It takes an
  offer before they answered too, with fewer candidates to give.
- castd may change codec at any picture, so a viewer that takes AV1 must offer H.264 and AV1 on its track, or its pictures stay on `media`.
- What does not fit SCTP's buffer waits in order. A viewer that lets 64 MiB pile up is let go.
- A peer is let go when its channels do not open within 20 s, when nothing it can prove arrives for 15 s, or when ICE has
  been disconnected for 5 s. The reason is in the event and in the log.
- The rate controller reads `queue_ms`: how far the pictures run ahead of their share of the estimate, or how long the
  oldest packet has waited to go out, whichever is more. `TRACK_SHARE` is that share.
- Over a link that is long and loses packets each one goes out twice, or with parity to a browser that takes it. `CAST_TRACK_COPIES` set to `1` or `0` says so whatever the link.

## Key files

- [src/host.blood](src/host.blood) — the port, its peers and its STUN questions.
- [src/peer.blood](src/peer.blood) — one viewer: its channels, its track, and when it is let go.
- [src/feedback.blood](src/feedback.blood) — the queue the rate controller reads, and when packets go out twice or with parity.
- [src/route.blood](src/route.blood) — which address a datagram to a server leaves from, through [shim/route.c](shim/route.c).
- [src/viewer.blood](src/viewer.blood) — what the editor's `mediaRtc.ts` does, for the tests.
- [src/host_tests.blood](src/host_tests.blood) — the port and its viewers in memory.

## Commands

```sh
_shared/awslc/build.sh linux-x64
blood test _sandbox/castd/crates/cast-rtc
```
