# desktop-automation

Drives a real desktop on Windows, Linux and macOS: screenshots, pointer, keyboard, windows, their controls and the clipboard.

Used by the [machine agent](../machine) on your computer and by the sandbox on its own desktop. It decides nothing about permissions; the caller passes what is allowed.

## Rules

- No native modules, so it works inside a single-file binary. X11 speaks the display's own wire protocol, with `import`, `wmctrl`, `xrandr` and `xdotool` behind it; X11 typing stays on `xdotool`. Wayland input speaks D-Bus, and sway its own persistent socket. On Windows one hidden PowerShell host stays for all but pictures, so `Add-Type` compiles once.
- Coordinates are pixels of the whole virtual desktop. A screenshot an agent sees is shrunk, so map its points back with the frame's `toDesktop`.
- Windows screenshots go through [win-launcher](../win-launcher). Defender blocks a PowerShell one as malware.
- Every Windows script declares per-monitor DPI awareness first, or a scaled screen is only partly captured.
- Agent-chosen text reaches PowerShell as base64, and window ids are checked before they reach any command.
- Under Wayland never try X11 capture tools: they return a black frame and succeed.
- On Intentic OS keys, pointer and looks go through `ic os hands`, which stays running: starting a program costs more than the action.
- An action answers once the screen reacted, with the part that changed where it is small. A wait listens to the screen, never to a fixed time.
- The last five minutes of the screen (`history/`) stay in the process that keeps them. Never write one to a disk or a log.
- What a click, a drag or a scroll is made of is worked out once, in `pointer-acts.ts`. A backend only carries the steps out, waits while the person holds a mouse button, and never leaves one down when it is stopped.
- macOS needs [cua-driver](https://github.com/trycua/cua). The pinned release is in `cua-pin.ts`, and the sandbox image must match it.

## Key files

- [src/index.ts](src/index.ts): `desktop()`, the backend per platform.
- [src/types.ts](src/types.ts): the `Desktop` interface.
- [src/screen-tools.ts](src/screen-tools.ts): the tools an agent uses.
- [src/pointer-acts.ts](src/pointer-acts.ts): the steps of each thing a mouse does, and how a drag is paced.
- [src/frames.ts](src/frames.ts): screenshot sizing and point mapping.
- [src/settle.ts](src/settle.ts): waiting for a change, and for the end of one.
- [src/history/kept.ts](src/history/kept.ts): what was on the screen before.
- [src/linux/x11.ts](src/linux/x11.ts): capture, pointer, settle, windows and monitors over the X11 wire.
- [src/linux/portal.ts](src/linux/portal.ts): Wayland input and the person's consent.
- [src/linux/hands.ts](src/linux/hands.ts): the helper of Intentic OS.
- [src/windows/windows-host.ts](src/windows/windows-host.ts): the PowerShell host.
