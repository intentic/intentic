# castd

One browser window's media daemon: it captures an X screen and streams picture, sound, pointer, keys and clipboard to viewers on a Unix socket.

The sandbox daemon starts one castd per window. netd relays `/system/browser-media/<session>` to its socket, so Node never touches a frame.

The engine is [cast-core](crates/cast-core) and the sockets are [cast-server](crates/cast-server). The X11 side is [cast-x11](crates/cast-x11). [cast-win](crates/cast-win) is the Windows side, which [remoted](../../_devices/remoted) uses to stream a person's own screen. Each encoder and sound library is a package of its own beside them.

## Rules

- Control endpoints (`/screenshot`, `/stats`, `/viewers/drop` and the rest) take no token. Only the socket file's permissions guard them.
- A media socket needs `?token=`, an HMAC signed with the `--key-file`. The daemon and remoted mint it, and [token.blood](crates/cast-core/src/token.blood) defines it.
- Start Xvfb with `-shmem` at the largest size a viewer may ask for, since RandR can only shrink it. Xvfb never removes that memory segment, so whoever starts it must mark it for removal.
- Pictures go out as AV1 in full colour ([cast-aom](crates/cast-aom)) while every viewer decodes it and it keeps up, and as H.264 otherwise. `--av1 false` turns AV1 off.
- A castd binary is GPL-2.0, because it links [x264](crates/cast-x264). Nothing else may depend on that package.

## Key files

- [src/main.blood](src/main.blood): wires the engine to the X11 display.
- [src/config.blood](src/config.blood): every command line flag.
- [src/works.blood](src/works.blood): which encoder and sound a machine gets.
- [xvfb.Dockerfile](xvfb.Dockerfile): the image's Xvfb, patched for smooth scrolling.

## Commands

```sh
blood test _sandbox/castd                         # needs Xvfb; without it the tests of a real screen skip
_tools/blood/build.sh linux-x64 castd.main _sandbox/castd/dist-bin/castd
bash _tools/scripts/image/build-castd.sh          # castd, castd-bench and Xvfb as the image takes them
castd-bench --socket <path> --session <name> --key-file <file>
```

## Credits

Capture, encoding, flow control and input come from [voxl](https://github.com/tembo/voxl) (Tembo, MIT). See [LICENSE](LICENSE).
