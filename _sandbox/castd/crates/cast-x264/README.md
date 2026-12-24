# cast-x264

x264 as an encoder of castd's pipeline, castd's default: tuned for low-latency streaming of a screen, with castd's own [patches](../../patches/x264).

x264 is GPL-2.0-or-later: a program that links this package is distributed under the GPL.

- `cast.x264.Encoder(options)` is a layer of [cast-core](../cast-core)'s `cast.encoder.Encoders` for `Kind.X264`. It needs `cast.x264.Native` and the
  encoders outside it, which it passes every other kind to.
- `Options.of_environment()` reads `CASTD_X264_INFO` (`debug` for every frame, anything else for a summary),
  `CASTD_NO_MBINFO` and `CASTD_DEBUG_ENCODER`.
- Two builds of it write the same stream but for rounding: rate control is floating-point code, and two compilers may take a
  different QP now and then.
- With more than one thread under a cap, x264 itself does not repeat its stream from run to run: slices read each other's running size.
- Only Linux is built, x64 and arm64.

## Key files

- [src/encoder.blood](src/encoder.blood) — the layer: rates, times and what is asked of each picture.
- [shim/shim.c](shim/shim.c) — x264's settings, and the checks before it reads a picture or a map.
- [build.sh](build.sh) — the static library per target, from the commit `_tools/blood/pins.env` pins.

## Commands

```sh
_sandbox/castd/crates/cast-x264/build.sh linux-x64
blood test _sandbox/castd/crates/cast-x264
```
