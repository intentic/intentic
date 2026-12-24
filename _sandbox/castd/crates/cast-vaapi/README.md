# cast-vaapi

VA-API's H.264 encoder for castd on Linux: Intel's, AMD's and, on WSL2, the GPU behind Mesa's D3D12 driver, through the machine's own libva, which is opened when the first encoder is asked for.

## Key files

- [src/encoder.blood](src/encoder.blood) — the encoder kinds `Vaapi` (takes I420) and `VaapiVpp` (takes BGRA too, converted by the GPU) of cast-core's `cast.encoder.Encoders`.
- [src/device.blood](src/device.blood) — which render node, driver, profile and entry point.
- [src/h264.blood](src/h264.blood) — the level, the SPS and the PPS, written here and handed to the driver.
- [src/driver.blood](src/driver.blood) — what the encoder asks of libva, and the words for each refusal.
- [shim/vaapi.h](shim/vaapi.h) — the whole C surface. The shim keeps the structs, the handles and `dlopen`; every number comes from Blood.
- [shim/va_api.h](shim/va_api.h) — the part of libva 2.22's headers it uses, under their MIT licence.

## How a program uses it

```
let settings = cast.vaapi.Settings.of_environment()
provide { cast.vaapi.Native, cast.vaapi.Libva.Live, cast.vaapi.Encoder(settings) } { ... }
```

`Encoder` answers for its two kinds and passes every other kind to the `Encoders` outside it.
`cast.vaapi.kind_of_environment()` is the kind to ask for, and `cast.vaapi.Gpu.device()` says what was found.

| Variable | What it says |
| --- | --- |
| `CAST_VAAPI_DEVICE` | the render node; else the first whose driver encodes H.264 |
| `CAST_VAAPI_LOW_POWER` | `0` leaves the low-power encoder alone |
| `CAST_VAAPI_RC` | `cbr` for constant bitrate where the driver has variable too |
| `CAST_VAAPI_VPP` | `1` asks for the GPU's conversion from BGRA |
| `LIBVA_DRIVER_NAME` | libva's own; when it is set, no other driver is tried |

## Conventions & gotchas

- Nothing is linked. A program with this package starts where there is no libva, and the encoder is refused with what
  the loader said.
- A driver that takes no packed headers writes its own SPS and PPS. The encoder then encodes one black picture when it
  opens and drops it, to say what the headers are; the stream starts with an IDR after it.
- A driver that answers a picture with no bytes is refused in words. Mesa's D3D12 driver does that on Intel GPUs.
- The tests need no GPU: they script libva. It has run behind the real libva 2.22 with a stand-in driver, and
  has not encoded on a GPU yet (2026-12-23).
