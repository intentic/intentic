# cast-nvenc

NVIDIA's hardware H.264 encoder for castd on Linux: NVENC sessions on a CUDA context, through the driver's own libraries, which are opened when the first encoder is asked for.

## Key files

- [src/encoder.blood](src/encoder.blood) — the encoder kind `Nvenc` of cast-core's `cast.encoder.Encoders`, and how castd's quality under a cap becomes NVENC's rate control.
- [src/driver.blood](src/driver.blood) — what the encoder asks of the driver, and the words for each refusal.
- [src/textures.blood](src/textures.blood) — the same encoder over Direct3D 11 textures, read where they are: [cast-win](../cast-win)'s.
- [src/wsl.blood](src/wsl.blood) — starting the program again with WSL2's driver directory on its library path.
- [shim/nvenc.h](shim/nvenc.h) — the whole C surface. The shim keeps the structs, the handles and `dlopen`; every number comes from Blood.
- [shim/nvenc_api.h](shim/nvenc_api.h) — the part of NVIDIA's API 12.1 header it uses, under that header's MIT licence.

## How a program uses it

```
cast.nvenc.reexec_with_wsl_libs()   // first in main
let settings = cast.nvenc.Settings.of_environment()
provide { cast.nvenc.Native, cast.nvenc.Driver.Live, cast.nvenc.Encoder(settings) } { ... }
```

`Encoder` answers for `Kind.Nvenc` and passes every other kind to the `Encoders` outside it, so
`cast.encoder.Encoders.Nothing` or another encoder goes around it. `cast.nvenc.Device.name()` is the GPU's name.

| Variable | What it says |
| --- | --- |
| `CASTD_NVENC_RC` | `cq` or `cqvbv`; anything else is the quality floor under the cap |
| `CASTD_NVENC_PRESET` | `2` to `7`, with or without a `p`; anything else is P1, the fastest |
| `CASTD_CUDA_DEVICE` | which GPU, as CUDA counts them; 0 when it is not set |

## Conventions & gotchas

- Nothing is linked. A program with this package starts where there is no NVIDIA GPU, and the encoder is refused with
  what the loader said.
- A rate change is `nvEncReconfigureEncoder` with neither a reset nor an IDR, so the stream carries on as P pictures.
  One that changes nothing NVENC is told is not sent.
- `libnvcuvid` needs `libdxcore.so`, which has no soname, so on WSL2 only the library path helps: hence the restart.
- The tests need no GPU: they script the driver. Over Direct3D it has run on an NVIDIA GPU in Windows; over
  CUDA, castd's way on Linux, it has not run on one yet (2026-12-23).
