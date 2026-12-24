# cast-opus

libopus as castd's sound encoder: Opus at 48 kHz, mono or stereo.

- `cast.opus.Encoder` is a layer of [cast-core](../cast-core)'s `cast.audio.Opus`. It needs `cast.opus.Native`.
- Linux (x64 and arm64) and Windows (x64).

## Key files

- [src/opus.blood](src/opus.blood) — the layer.
- [shim/shim.c](shim/shim.c) — the encoder; [shim/decoder.c](shim/decoder.c) is libopus's decoder, for the tests.
- [build.sh](build.sh) — the static library per target, from the release `_tools/blood/pins.env` pins.

## Commands

```sh
_sandbox/castd/crates/cast-opus/build.sh linux-x64
blood test _sandbox/castd/crates/cast-opus
```
