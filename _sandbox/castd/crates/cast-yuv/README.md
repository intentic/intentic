# cast-yuv

libyuv as castd's converter from the screen's BGRX to what its encoders take: 4:2:0 for H.264, 4:4:4 for AV1.

- `cast.yuv.Converter` is a layer of [cast-core](../cast-core)'s `cast.convert.Convert`. It needs `cast.yuv.Native`. A program without it uses `Convert.Portable`,
  which differs by at most 1 in brightness and 2 in colour.
- It is there for speed: a 1920x1080 picture took 0.3 ms of one core against 2.1 ms for `Convert.Portable` in a release build
  (2026-12-23), and 3840x2160 about 2.2 ms against 8.5.
- Only Linux is built, x64 and arm64.

## Key files

- [src/convert.blood](src/convert.blood) — the layer.
- [shim/shim.c](shim/shim.c) — the two calls, and the checks before them.
- [build.sh](build.sh) — the static library per target, from the source archive `_tools/blood/pins.env` pins.

## Commands

```sh
_sandbox/castd/crates/cast-yuv/build.sh linux-x64
blood test _sandbox/castd/crates/cast-yuv
```
