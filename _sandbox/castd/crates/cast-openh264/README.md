# cast-openh264

Cisco's openh264 as an encoder of castd's pipeline: the software encoder with no GPL in it, for a program that may not carry x264.

- `cast.openh264.Encoder` is a layer of [cast-core](../cast-core)'s `cast.encoder.Encoders` for `Kind.Openh264`. It needs `cast.openh264.Native` and the
  encoders outside it, which it passes every other kind to.
- Rate control is openh264's own, except for a picture that stands still, which is encoded once or twice at the QP its budget affords.
- No C++ runtime is needed: the library's few demands on one are in [shim/runtime.cpp](shim/runtime.cpp).
- Linux (x64 and arm64) and Windows (x64).

## Key files

- [src/encoder.blood](src/encoder.blood) — the layer: rates, and how a still picture is painted over.
- [src/still.blood](src/still.blood) — the QP of a still pass, and what screen-content mode does with it.
- [shim/shim.c](shim/shim.c) — openh264's settings, and the checks before it reads a picture.
- [shim/decoder.c](shim/decoder.c) — its decoder, for the tests: only a program that asks for it links it.
- [build.sh](build.sh) — the static library per target, from the release `_tools/blood/pins.env` pins.

## Commands

```sh
_sandbox/castd/crates/cast-openh264/build.sh linux-x64
blood test _sandbox/castd/crates/cast-openh264
```
