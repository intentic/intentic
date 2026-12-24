# cast-win

The Windows side of cast-core: captures each monitor, encodes it on the GPU where it can, and carries input, clipboard and sound.

remoted's Windows build links it. The Windows calls are C, in [shim](shim); what to do with their answers is Blood and is tested on Linux, on scripted ones.

## Rules

- Never activate NVIDIA's Media Foundation encoder where NVENC is driven directly. It leaves the driver refusing the next NVENC session.
- The duplication thread has its own D3D11 device. `AcquireNextFrame` holds the device lock while it waits.
- A desktop that cannot be captured shows a placeholder saying why, never the last frame frozen.
- The lock screen and admin prompts are visible only to the SYSTEM helper, which remoted's Windows service starts.
- Test on a real PC. A virtual or remote display falls back to GDI, which is slower.

## Key files

- [src/duplicate.blood](src/duplicate.blood): desktop duplication, and losing and regaining the desktop.
- [src/select.blood](src/select.blood): which encoder a monitor gets.
- [src/input.blood](src/input.blood): keys, text and pointer.
- [src/session.blood](src/session.blood): why a desktop cannot be captured.
- [src/helper/helper.blood](src/helper/helper.blood): the SYSTEM helper for the secure desktop.
- [../cast-win-programs](../cast-win-programs): the program to look at all of it with on a PC.

## Commands

```sh
blood test _sandbox/castd/crates/cast-win
_tools/blood/build.sh windows-x64 cast.win.programs.main cast-win.exe      # then run it on Windows
```

## Credits

Input and sound follow voxl's Windows backend (MIT, [LICENSE](../../LICENSE)).
