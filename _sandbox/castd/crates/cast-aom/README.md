# cast-aom

libaom as an encoder of castd's pipeline: AV1 in full colour (4:4:4), tuned for a live screen.

H.264 as browsers decode it halves the colour in both directions, so coloured text is blurred while it moves. AV1 here keeps every pixel's colour, and
finds a scroll however far it went.

## What it is worth

1920x1080 of coloured code scrolling at 60 pictures a second on a real Xvfb, read back from the editor's own viewer
(2026-12-25). The difference from the screen is in dB, more is better:

| Scroll | AV1 | H.264 |
| --- | --- | --- |
| 3 px a picture | 47.1 dB at 0.8 Mbit/s | 36.8 dB at 5.6 Mbit/s |
| 12 px a picture | 45.3 dB at 1.5 Mbit/s | 36.6 dB at 1.9 Mbit/s |
| 3 px, on 3 Mbit/s with a 60 ms round trip | 46.5 dB, 60 pictures/s | 36.2 dB, 50 pictures/s |

It takes about one core where x264 takes a third of one, 5 ms a picture, and 14 to 20 ms on a busy full-screen game.
[choice.blood](../cast-core/src/choice.blood) goes back to H.264 where that is too slow.

## Rules

- Only software decodes AV1 in full colour, so a viewer must have said that it does (`av1=1` on the media socket).
- A viewer that plays no H.264 (`h264=0`: Intentic's own browser, which carries no licensed codec) gets AV1 however slow it is, and everybody
  beside it too. Remoted makes AV1 for such a viewer alone.
- libaom's own rate control is off: it moves a few steps a picture, too slow for a page that opens. [rate.blood](src/rate.blood) picks each picture's
  quantizer.
- An access unit has no temporal delimiter, and each of its parts says its own size. RTP and the web viewer rely on both.
- Built for Linux (x64 and arm64) and, for remoted, Windows x64. The build needs `cmake`, `perl` and `nasm`.

## Key files

- [src/encoder.blood](src/encoder.blood): the layer of [cast-core](../cast-core)'s `cast.encoder.Encoders` for `Kind.Aom`.
- [src/rate.blood](src/rate.blood): how fine each picture is.
- [shim/shim.c](shim/shim.c): libaom's settings, and the checks before it reads a picture or a map.
- [shim/decoder.c](shim/decoder.c): libaom's decoder, for the tests.
- [build.sh](build.sh): the static library per target, from the release `_tools/blood/pins.env` pins.

## Commands

```sh
_sandbox/castd/crates/cast-aom/build.sh linux-x64
blood test _sandbox/castd/crates/cast-aom
```
