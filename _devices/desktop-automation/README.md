# desktop-automation

Drives a real desktop on Windows, Linux and macOS: screenshots, pointer, keyboard, windows, their controls and the clipboard.

Used by the [machine agent](../machine) on your computer and by the sandbox on its own desktop. It decides nothing about permissions; the caller passes what is allowed. The screen tools agents see are defined here once.

## Rules

- No native modules, so it works inside a single-file binary. X11 capture, pointer and settle speak the display's own wire protocol, with `import` and `xdotool` behind them; X11 typing stays on `xdotool`. Wayland input speaks D-Bus, and sway its own socket.
- Coordinates are pixels of the whole virtual desktop. A screenshot an agent sees is shrunk, so map its points back with the frame's `toDesktop`.
- Windows screenshots go through [win-launcher](../win-launcher). Defender blocks a PowerShell screen capture as malware; do not bring it back.
- Every Windows script declares per-monitor DPI awareness first, or a scaled screen is only partly captured.
- Agent-chosen text reaches PowerShell as base64, and window ids are checked before they reach any command.
- Under Wayland never try X11 capture tools: they return a black frame and succeed.
- On Intentic OS keys, pointer and quick looks go through `ic os hands`, which stays running: a program started per action costs more than the action.
- macOS needs [cua-driver](https://github.com/trycua/cua). The pinned release is in `cua-pin.ts`, and the sandbox image must match it.

## Key files

- [src/index.ts](src/index.ts): `desktop()`, the backend per platform.
- [src/types.ts](src/types.ts): the `Desktop` interface.
- [src/screen-tools.ts](src/screen-tools.ts): the tools an agent uses.
- [src/frames.ts](src/frames.ts): screenshot sizing and point mapping.
- [src/linux/x11.ts](src/linux/x11.ts): direct X11 wire capture (`GetImage`), geometry, XTEST pointer and XDamage settle.
- [src/linux/portal.ts](src/linux/portal.ts): Wayland input and the person's consent.
- [src/linux/hands.ts](src/linux/hands.ts): the helper of Intentic OS.
- [src/windows/native-capture.ts](src/windows/native-capture.ts): Windows capture.
