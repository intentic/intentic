# cast-pulse

A PulseAudio source as castd's sound, on Linux; PipeWire's Pulse server answers it too.

- `cast.pulse.Source(options)` is a layer of [cast-core](../cast-core)'s `cast.audio.Sound`. It needs `cast.pulse.Native`. `Options.of(name)` is castd's own; its
  fields set another client name and a longer backlog.
- `cast.pulse.available()` says whether libpulse-simple opens on this computer, and if not, why.
- libpulse-simple is opened at run time and never linked, so a program runs where there is none.
- A read waits in C for the next 10 ms and holds a thread of the pool meanwhile.

The tests cover what happens without a server. To hear a real one, start a private `pulseaudio` with a null sink and record its monitor.

## Key files

- [src/pulse.blood](src/pulse.blood) — the layer.
- [shim/shim.c](shim/shim.c) — the library opened by name, and the stream.

## Commands

```sh
blood test _sandbox/castd/crates/cast-pulse
```
