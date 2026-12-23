# castd

One browser window's media daemon: a Rust process that captures an X screen and streams picture, sound, pointer, keys and clipboard to viewers on a Unix socket.

The sandbox daemon starts one castd per window. netd relays `/system/browser-media/<session>` to its socket, so Node never touches a frame. The messages are defined in `_sandbox/netd/crates/browser-wire`.

The engine is in [cast-core](crates/cast-core), the X11 side in [cast-x11](crates/cast-x11), and the Windows side in [cast-win](crates/cast-win), which `_devices/remoted` uses to stream a person's own screen.

## Rules

- Control endpoints (`/screenshot`, `/stats`, `/viewers/drop` and the rest) take no token. Only the socket file's permissions guard them.
- A media socket needs `?token=`, an HMAC signed with the `--key-file`. The daemon and remoted mint it, and [token.rs](crates/cast-core/src/token.rs) defines it.
- Start Xvfb with `-shmem` at the largest size a viewer may ask for, since RandR can only shrink it. Xvfb never removes that memory segment, so whoever starts it must mark it for removal.
- castd is its own Cargo workspace, so netd builds without x264.
- A castd binary is GPL-2.0, because it links x264.

## Building and testing

Needs `libx264-dev libyuv-dev libopus-dev libffmpeg-nvenc-dev pkg-config clang libclang-dev`. It runs without the patches to x264 and Xvfb in [patches](patches), but slower. [build.Dockerfile](build.Dockerfile) builds the patched set.

```sh
cargo test --workspace
castd-bench --socket <path> --session <name> --key-file <file>
```

The integration test skips itself when Xvfb or Chromium is missing.

## Key files

- [src/main.rs](src/main.rs): wires the engine to the X11 display.
- [src/config.rs](src/config.rs): every command line flag.
- [crates/cast-core/src/video.rs](crates/cast-core/src/video.rs): capture to encoder to viewers.
- [crates/cast-core/src/media.rs](crates/cast-core/src/media.rs): one viewer's socket.
- [build.Dockerfile](build.Dockerfile): the image recipe.

## Credits

Capture, encoding, flow control and input come from [voxl](https://github.com/tembo/voxl) (Tembo, MIT). See [LICENSE](LICENSE).
