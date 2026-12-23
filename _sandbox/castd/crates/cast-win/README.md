# cast-win

The Windows side of cast-core: captures each monitor, encodes it on the GPU where it can, and carries input, clipboard and sound.

remoted's Windows build links it. On any other target the crate is empty.

## Rules

- Never activate NVIDIA's Media Foundation encoder where NVENC is driven directly. It leaves the driver refusing the next NVENC session.
- The duplication thread has its own D3D11 device. `AcquireNextFrame` holds the device lock while it waits.
- A desktop that cannot be captured shows a placeholder saying why, never the last frame frozen.
- The lock screen and admin prompts are visible only to the SYSTEM helper, which remoted's Windows service starts.
- Test on a real PC. A virtual or remote display falls back to GDI, which is slower.

## Testing

```sh
cargo xwin check -p cast-win --target x86_64-pc-windows-msvc --tests --examples
cargo xwin test -p cast-win --target x86_64-pc-windows-msvc --release --no-run
cargo xwin build -p cast-win --target x86_64-pc-windows-msvc --release --examples
```

Run the built `.exe` files on Windows. `probe` lists monitors and tests every encoder, `audioprobe` does the same for sound.

## Key files

- [src/capture.rs](src/capture.rs): desktop duplication, and losing and regaining the desktop.
- [src/select.rs](src/select.rs): which encoder a monitor gets.
- [src/input.rs](src/input.rs): keys, text and pointer.
- [src/session.rs](src/session.rs): why a desktop cannot be captured.
- [src/helper/mod.rs](src/helper/mod.rs): the SYSTEM helper for the secure desktop.

## Credits

Input and sound follow voxl's Windows backend (MIT, [LICENSE](../../LICENSE)). openh264 is Cisco's (BSD-2-Clause).
