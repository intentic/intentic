# cast-core

castd's streaming engine without a platform: the media socket, the shared encoder, rate control, tokens and peer connections.

A platform brings a screen source, a capture, an input sink and optionally a sound source. [cast-x11](../cast-x11) is the Linux one, [cast-win](../cast-win) the Windows one.

## Rules

- The control endpoints need no token. Whoever accepts a connection decides who reaches them.
- A capture that fails for good ends the process unless `Hub::on_fatal` is set. A daemon doing other work must set it.
- openh264 needs NASM at build time. Without it the build succeeds in plain C and is many times slower.
- `x264` is GPL. A Windows build takes no default features and uses `openh264` and `opus1`.
- Test NVIDIA, VA-API and Windows paths on real hardware. Some drivers crash or return empty pictures, so a long-lived daemon tests an encoder in a child process.
- str0m is pinned to intentic's fork in the workspace `Cargo.toml`. remoted pins the same commit.

## Building and testing

```sh
cargo test -p cast-core
cargo xwin build -p cast-core --target x86_64-pc-windows-msvc --no-default-features
```

[examples/wanbench](examples/wanbench) measures what a viewer sees over a slow, lossy link.

## Key files

- [src/capture.rs](src/capture.rs): what a platform implements for the picture.
- [src/encoder.rs](src/encoder.rs): encoder kinds, fallback and self-test.
- [src/video.rs](src/video.rs): damage, sharpening, the per-viewer send and skip.
- [src/rate.rs](src/rate.rs): which viewer sets the bitrate.
- [src/packed.rs](src/packed.rs): exact pixels for a still screen across a network.
- [src/server.rs](src/server.rs): the socket upgrade and control endpoints.
