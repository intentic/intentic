# rtc

WebRTC for castd and remoted: one peer connection to a browser, with H.264 or AV1 pictures one way, data channels both ways, and an estimate of what the network between them can carry.

The protocols are Blood code, and every cipher, hash and handshake is AWS-LC's through [awslc](../awslc).

- A connection is given datagrams and times, and gives datagrams and events back. It opens no socket and reads no clock, so
  any event loop can drive it, and the tests run it through a bad network on a clock of their own.
- It answers an offer (or makes one, for tests), and finds the peer with ICE: lite where the browser does the checking, full
  where both do. It takes H.264 in packetization mode 1, AV1 in full colour (profile 1), data channels, and nothing else. No audio track, no TURN, no TCP
  candidates, no ICE restart: a browser that loses its connection makes a new one.
- Every length a peer sends is checked and every buffer has a limit. A datagram that does not verify changes nothing, and
  only a checked one counts as a sign of life.
- A browser says for each packet when it arrived (transport-wide congestion control). [src/bwe.blood](src/bwe.blood) turns
  that into a bit rate the way libwebrtc and `str0m` do, and given `str0m`'s input it gives `str0m`'s numbers.
- Lost packets are sent again on request. A connection can also send each one twice, for links where asking takes too
  long, with the copy some packets behind so that one burst does not take both. A browser that takes FlexFEC, which is
  Chromium's, gets parity instead: [src/fec.blood](src/fec.blood) makes up for more, and where the link is short of room
  for about 60% more bytes instead of 100%.

## Key files

- [src/rtc.blood](src/rtc.blood) — `rtc.Connection`, the way in: offers and answers, datagrams, events, times.
- [src/ice.blood](src/ice.blood), [src/stun.blood](src/stun.blood), [src/candidate.blood](src/candidate.blood) — finding an address that works, and noticing when it stops.
- [src/sdp.blood](src/sdp.blood) reads a description, [src/describe.blood](src/describe.blood) writes one.
- [src/media.blood](src/media.blood) — RTP and RTCP together: [outgoing](src/outgoing.blood) and [incoming](src/incoming.blood) streams, [h264](src/h264.blood) and [av1](src/av1.blood) packets, [parity](src/fec.blood), [srtp](src/srtp.blood).
- [src/bwe.blood](src/bwe.blood) — the estimate, from [delay](src/delay.blood), [loss](src/loss.blood), what [arrived](src/arrived.blood) and [probes](src/probe.blood). [src/pacer.blood](src/pacer.blood) spreads the packets to match it.
- [src/sctp.blood](src/sctp.blood) with [sctp_send](src/sctp_send.blood) and [sctp_receive](src/sctp_receive.blood), and the data channels on it in [channel](src/channel.blood).
- [src/driver.blood](src/driver.blood) — one connection on one socket with a loop of its own, for tests and tools.
- [src/rtc_tests.blood](src/rtc_tests.blood) — two connections through a network that loses, delays, repeats, reorders and damages.

## Commands

```sh
_shared/awslc/build.sh linux-x64
blood test _shared/rtc
blood test _shared/rtc -k "no text stops" --seeds 0:300
```
