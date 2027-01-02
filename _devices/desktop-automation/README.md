# desktop-automation

Drives a real desktop on Windows, Linux and macOS: screenshots, pointer, keyboard, windows, their controls and the clipboard.

Used by the [machine agent](../machine) on your computer and by the sandbox on its own desktop. It decides nothing about permissions; the caller passes what is allowed. The screen tools agents see are defined here once.

## Rules

- No native modules, so it works inside a single-file binary. X11 capture, geometry, pointer, settle, EWMH windows/focus and RandR 1.5 monitors speak the display's own wire protocol, with `import`, `wmctrl`, `xrandr` and `xdotool` behind them; X11 typing stays on `xdotool`. Wayland input speaks D-Bus, and sway its own persistent socket. Windows input, windows, focus, clipboard and UI Automation share one persistent hidden PowerShell host (`windows/windows-host.ts`) so `Add-Type` compiles once per process.
- Coordinates are pixels of the whole virtual desktop. A screenshot an agent sees is shrunk, so map its points back with the frame's `toDesktop`.
- Windows screenshots go through [win-launcher](../win-launcher). Defender blocks a PowerShell screen capture as malware; do not bring it back.
- Every Windows script declares per-monitor DPI awareness first, or a scaled screen is only partly captured.
- Agent-chosen text reaches PowerShell as base64, and window ids are checked before they reach any command.
- Under Wayland never try X11 capture tools: they return a black frame and succeed.
- On Intentic OS keys, pointer and quick looks go through `ic os hands`, which stays running: a program started per action costs more than the action.
- What a click, a drag or a scroll is made of is worked out once, in `pointer-acts.ts`. A backend only carries the steps out, waits while the person holds a mouse button, and never leaves one down when it is stopped.
- macOS needs [cua-driver](https://github.com/trycua/cua). The pinned release is in `cua-pin.ts`, and the sandbox image must match it.

## Key files

- [src/index.ts](src/index.ts): `desktop()`, the backend per platform.
- [src/types.ts](src/types.ts): the `Desktop` interface.
- [src/screen-tools.ts](src/screen-tools.ts): the tools an agent uses.
- [src/pointer-acts.ts](src/pointer-acts.ts): the steps of each thing a mouse does, and how a drag is paced.
- [src/frames.ts](src/frames.ts): screenshot sizing and point mapping.
- [src/linux/x11.ts](src/linux/x11.ts): direct X11 wire capture (`GetImage`), geometry, XTEST pointer, XDamage settle, EWMH windows/focus and RandR 1.5 monitors.
- [src/linux/portal.ts](src/linux/portal.ts): Wayland input and the person's consent.
- [src/linux/hands.ts](src/linux/hands.ts): the helper of Intentic OS.
- [src/windows/native-capture.ts](src/windows/native-capture.ts): Windows capture.
- [src/windows/windows-host.ts](src/windows/windows-host.ts): persistent Windows PowerShell host for Win32 input, windows, clipboard and UI Automation.
