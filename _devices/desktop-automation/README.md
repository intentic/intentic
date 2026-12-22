# desktop-automation

Moves a real desktop from Node on Windows and Linux: captures the screen, moves the pointer, clicks, types, scrolls, lists and focuses windows, reads a window's controls, and uses the clipboard.

```mermaid
flowchart LR
    machine["intentic-machine<br/>a person's computer"] --> tools["screen tools<br/>screenshot, windows, controls, pointer, clipboard"]
    sandbox["sandbox daemon<br/>its own virtual desktop"] --> tools
    tools --> desktop(["desktop()"])
    smoke["desktop-smoke-windows"] --> desktop
    desktop -->|"Windows screen"| launch["intentic-launch.exe<br/>shipped beside the agent"]
    desktop -->|"Windows input, windows, controls"| ps["PowerShell calling user32"]
    desktop -->|"Linux X11"| x11["xdotool, wmctrl, xclip"]
    desktop -->|"Linux Wayland"| wl["Remote Desktop portal over D-Bus,<br/>wtype, ydotool, sway IPC"]
    desktop -->|"macOS; Linux elements; opt-in anywhere"| cua["cua-driver over MCP stdio"]
```

- Runs on the user's device inside [`intentic-machine`](../machine), and in the sandbox over its own desktop. It decides
  nothing about permissions: each says what its agent may do.
- The tools an agent drives a screen with are here once (`screen-tools.ts`, exported as
  `@intentic/desktop-automation/screen-tools`): the screenshot, the window list, focus, the clipboard, a window's controls,
  and the pointer and keyboard. `screenTools(seat, gate)` takes the desktop with what has been shown of it (the seat), and
  what is allowed (the gate): the machine's switches, its typed-text rules and the notice its person can pause from; the
  sandbox's refusal while its owner drives. Each tool comes back as its arguments and what a call does; the surface that
  publishes it gives the name and the description. (2026-12-21) Until then each surface had its own copy.
- No native modules, so it works from a single-file compiled binary: every action runs an existing program
  (`run.ts`), and a missing one fails with a `DesktopError` that says what to install. The one exception is Wayland
  input on GNOME and KDE, which speaks D-Bus itself (below).
- Coordinates are pixels of the whole virtual desktop, its top-left at `(0,0)`: points, window bounds, display bounds
  and element bounds alike. On Windows each action adds the virtual desktop's origin, which is not `(0,0)` on every
  multi-monitor setup.
- A screenshot an agent sees is a frame (`frames.ts`): captured at the screen's own resolution, cut to a region if
  asked, shrunk to fit what a model reads whole (1456 px on the long edge, 1.15 megapixels), and given an id. A point
  read off it is mapped back by `toDesktop`; `FrameLog` refuses one read off a frame that is no longer the newest, and
  recognises a capture identical to the newest. Past those limits a model API shrinks the image itself and every
  coordinate read off it lands short. The PNG decoding, cropping, area-average shrinking and encoding are pure
  TypeScript over `node:zlib` (`png.ts`), about 0.2 s for a 5760×2160 desktop.
- Every Windows script declares itself per-monitor DPI-aware (v2) first (`windows/windows-dpi.ts`). Without it, a 4K monitor at
  150% reads as 2560×1440 and only its top-left part is ever captured. Only per-monitor v2, no older fallback: the
  system-wide `SetProcessDPIAware` reads a mixed-DPI desk wrong in a new way, and Defender rejected the script that
  carried both beside a screen copy (2026-10-05, on a 4K-at-150% monitor beside a 1920×1200 one).
- A Windows screenshot runs no script (`windows/native-capture.ts`). Defender's script scanner refuses the PowerShell
  capture (Add-Type beside `CopyFromScreen`) as malware ("This script contains malicious content"), and still did on
  2026-12-08. So the screen, the virtual desktop's size and the monitor list are read by `intentic-launch.exe`
  ([win-launcher](../win-launcher)), which ships signed beside the agent and makes the same GDI calls itself. Without
  a launcher that can capture (none beside the agent, or one older than it), a screenshot fails saying so and how to
  get one; since 2026-12-08 it no longer falls back to the script, which on a stock Windows 11 only ever ended in that
  refusal. The size and monitor scripts, which the scanner lets through, remain the fallback for an older launcher.
- `elements()` reads a window's controls through UI Automation (`windows/elements-windows.ts`, Windows only): one cache request
  over the whole subtree, from a C# helper PowerShell compiles, under a second for a VS Code window of 1330 controls.
  Chromium and Electron windows build their tree only once asked, so a bare first read is read again. An element is
  found again by its runtime id; `elementAct` invokes, sets, toggles, expands, collapses, selects or focuses it through
  its pattern, without the pointer, on a thread given 4 s, since an Invoke that opens a modal dialog does not return.
- What an agent reads of a window's controls (`elements.ts`): the operable ones, each with a short ref minted into an
  `ElementRefs` (view.ts), and one accessibility action on one of them. A set-of-marks screenshot (`marks.ts`, `@intentic/desktop-automation/marks`) reads one window's controls,
  captures the frame, and draws a numbered box on each visible one with a legend of `[n] role "name" ref=…`; the boxes
  are drawn on the frame's pixels after it was cut and shrunk, by `draw.ts`: outlines and labels from a built-in 3×5
  digit font, placed so labels do not cover each other where a spot allows. Where the controls cannot be read, the
  screenshot still comes, saying why.
- `.desktop` files are read as a launcher reads them (`linux/desktop-entries.ts`, exported as
  `@intentic/desktop-automation/desktop-entries`): which entries it shows, their name, and the command each starts. The
  sandbox lists its own for the owner's screen with it, and the machine a Linux computer's installed apps.
- `desktop({ env })` runs every program with that environment, so one process can drive a display of its own (the
  sandbox's agent desktop) without writing `DISPLAY` into its own `process.env`.
- [cua-driver](https://github.com/trycua/cua) (cua-driver-rs) is driven over its own MCP server on stdio
  (`src/cua/`: `cua-client.ts`, `cua.ts`), never loaded into this process. It is the whole backend on macOS, where this package
  has no input of its own: without it every input method there throws, naming how to install it. On Linux it reads a
  window's controls through AT-SPI, which nothing here speaks without a native module. `INTENTIC_DESKTOP_DRIVER=cua`
  puts every platform on it, for its background delivery.
- (2026-11-30) **Intentic provides one release of it.** `cua-pin.ts` names cua-driver-rs 0.69.0 and the sha256 of
  each archive Intentic installs. The sandbox image's browser pack installs the Linux binaries at those sums (the
  sandbox's `desktop/cua-driver-pin.test.ts` holds the Dockerfile to them), and `intentic-machine cua-driver install`
  puts the same release on a device, at the owner's word. It is looked for at `INTENTIC_CUA_DRIVER`, then where
  intentic-machine installs it (`~/.intentic/machine/bin/cua-driver`), then on PATH, then where its own installers put
  it.
- What its answers become (`cua-elements.ts`): roles in UI Automation's words, as the Windows backend gives them
  (`push button` and `AXButton` both read `button`, `entry` reads `edit`, `link` reads `hyperlink`). Static text the
  driver lists apart from controls comes back as `text` elements with no actions. A container with no name, no value
  and nothing to do is left out, and so is text that only repeats its control's name. GTK 4 reports every control
  at its window's top-left corner, so such a control's place reads as unknown rather than as a corner to click.
- Acting goes by the driver's tokens, which hold only until the same window is read again. (2026-11-30) A window's
  latest listing is kept per driver session, not per `Desktop`, because the sandbox's desktop tools build a new
  `Desktop` for every call: a marked screenshot's refs reached a click through another instance, which had never seen
  them. `element()` reads the window again for fresh places, finds each listed control in that read (same role and
  depth, then same name, or the same row where GTK 3 renamed a field after its text), and acts by the new token. A
  control the read no longer has is refused, and so is any ref from before the latest listing. `set_value` and a press
  go in the background first. Where the driver answers that only the foreground gets through, the adapter tries once more in
  the foreground, and the window comes forward for that one action: Chromium and Electron fields have no accessibility
  write route on Linux, and a GTK 3 tab only takes the real pointer. `focus` is not offered. On macOS a missing
  Accessibility or Screen Recording grant is refused before any action, naming the switch and where it is.
- Measured against cua-driver-rs 0.69.0 on the sandbox desktop (Xvfb, openbox, AT-SPI 2.56, 2026-11-30):

  | Window | Elements | Read, warm (cold) |
  | --- | --- | --- |
  | zenity 4.1 (GTK 4) | 11 | 70-90 ms (210 ms) |
  | yad 0.40 (GTK 3) | 6 | 25-40 ms |
  | gtk3-demo (GTK 3) | 172 | 245-280 ms |
  | Chromium 156 | 43 | 440-450 ms (920 ms) |
  | Electron 45 | 19 | 65-90 ms (550 ms) |
  | FeatherPad (Qt 6.8) | 29 | 200-210 ms |

  `set_value` wrote a GTK field in 7-30 ms, a Chromium field in 1.1-2 s (typed in the foreground). A press by token
  took 0.3-1 s. Pointer, keys, text, scroll, drag, the clipboard and the screenshot all answered on the desktop
  target. Two driver faults: `set_value` on a GTK 3 entry also fires the entry's `activate` action, which in a dialog
  presses its default button (yad submitted its form); and asked about a program that never joined the accessibility
  bus, the driver answered with another process's tree of the same program. That second one is caught here, since
  none of the controls lie inside the window asked about, and refused. The driver's own cursor overlay is turned off
  (`--no-overlay`), because it showed in every capture of the display but the driver's own. macOS is untested.
- On Wayland, window listing and focus work only under sway. (2026-12-04) GNOME Shell gives a window list only to its
  own extensions and Intentic installs none, and KWin gives one only to a KWin script, so both are refused naming the
  desktop and what to do instead: a screenshot to see, a click to bring a window forward.
- (2026-12-04) A Wayland screenshot tries the desktop's own tool first, and names it first when none is installed:
  gnome-screenshot under GNOME, spectacle under KDE, grim elsewhere (`grabbers` in `screen.ts`). grim needs wlroots'
  screencopy, which GNOME's and KDE's compositors lack, and Ubuntu 24.04 ships none of the three, so the hint used to
  lead with a tool that cannot work there. X11 tools are not tried under Wayland: they reach only XWayland and exit
  cleanly with a black frame, which used to come back as the screenshot. Every Linux capture is of the whole screen, so
  each leaves the screen's size behind, and `frame()` answers from one taken in the last 30 s: under Wayland nothing
  else says the size, and every click used to capture the screen once more to map its point.
- (2026-12-15) **Where no Wayland tool answers, the desktop's Screenshot portal does** (`linux/screenshot-portal.ts`):
  `org.freedesktop.portal.Screenshot` with `interactive` off, on the same D-Bus client as the input portal, so a stock
  Ubuntu 24.04 needs nothing installed. xdg-desktop-portal asks the person once, for every program outside a Flatpak
  ("Allow Applications to Take Screenshots?"), waits up to 2 minutes for them, and remembers the answer; a Deny is said
  with how to clear it. The portal writes the image to a file (GNOME: `~/Pictures/Screenshots`), which is read and
  deleted. It comes after the installed tools, which ask nothing, so a desktop that captured before captures the same
  way. Tried against a stand-in portal on a private bus, not yet on a real GNOME or KDE desktop.
- (2026-12-04) **Wayland input on GNOME and KDE goes through the Remote Desktop portal** (`linux/portal.ts`). Mutter and
  KWin let no client synthesise input: wtype needs a virtual-keyboard protocol they lack, and ydotool needs root's
  `/dev/uinput`. Both implement `org.freedesktop.portal.RemoteDesktop`, whose session lives exactly as long as the D-Bus
  connection that opened it, so `linux/dbus.ts` (with `dbus-wire.ts`) is a small D-Bus client in TypeScript over a unix
  socket, held for the process's life, one per session bus: SASL EXTERNAL, marshalling, calls, errors and signals,
  nothing else. The first input opens a session: `CreateSession`, `SelectDevices` (keyboard and pointer, persist mode 2,
  the saved restore token), `ScreenCast.SelectSources` (monitors, since an absolute pointer position is only taken
  relative to a stream), then `Start`, which shows the person GNOME's "Remote Desktop" dialog (or KDE's) once and waits
  up to 2 minutes for them, then takes it down. GNOME 46's dialog has "Remember This Selection" ticked and "Allow Remote
  Interaction" off: Share alone grants no input, and the agent is told to ask for that switch. The token that comes
  back is written to the file `desktop({ remoteDesktopTokenFile })` names (the machine's
  `~/.intentic/machine/remote-desktop-token.json`, mode 0600), so a restarted agent starts again without the dialog. A
  session no action used for 5 minutes is closed, which takes GNOME's sharing indicator off the top bar, and the next
  action restores it from the token. A session the person stops from that indicator forgets the token, and for a minute
  every action is refused telling the agent to ask in chat; after that the next one asks on screen again. A no is held
  back the same way. GNOME also closes the session as the screen locks: that keeps the token, nothing is started while
  the screen is locked (it would type into the lock screen), and the first action after the unlock restores it. Logging
  out closes the bus, which ends the session and keeps the token.
- Measured on Ubuntu 24.04, GNOME 46 (Mutter 46.2) on Wayland, xdg-desktop-portal 1.18.4 with its GNOME backend 46.2 (2026-12-04),
  driving GNOME Text Editor: text with every ASCII symbol, chords (ctrl+End, shift+Home), a click placing the caret
  between two given letters, a right-click whose menu opened at the point, a double-click selecting a word, a drag
  selecting lines, and wheel notches up. A second process started from the token with no dialog, its first click done
  in 0.8 s; the dialog was shown once. Stopping the session from the top bar's indicator, locking the screen, Cancel,
  Share with interaction off, and no answer each came back as the sentence for it. With US the only layout, "zażółć"
  was refused and the editor left as it was; with Greek and US set up and Greek active, "αβγ δ" went in whole (by the
  legacy keysyms) with the caveat naming its letters, while " abc;" came out as " ;", the case the Latin-letters caveat
  is for.
- Keys go as X11 keysyms (`linux/keysyms.ts`), which the compositor turns into the person's own layout's keys, Shift
  and AltGr included. Mutter matches a keysym by its number, so a character goes by the one layouts name it with: the
  legacy keysym where keysymdef.h has one (Latin-2 to Latin-4, Cyrillic, Greek, Hebrew, Arabic, Thai, marks like — and
  „), else the Unicode form. That table is generated from keysymdef.h and xkeyboard-config's layouts, and checked in a
  test against the 8-bit character sets its blocks were laid out from.
- (2026-12-04) **A character the active layout has no key for is skipped without a word** from the desktop (on a US
  layout "zażółć" came out as "za"), and no portal or compositor interface lists a layout's keys. So `type` answers a
  caveat (`linux/layouts.ts`): printable ASCII, Enter and Tab pass, and every other character is named, with a look at
  the screen or a paste through the clipboard as what to do; the machine's `device` tool puts it after "Typed N
  characters.". Where GNOME's settings (`gsettings`) show the plain US layout as the only one, with no xkb option that
  puts a character on a key, those characters certainly have no key, and the text is refused before a key is pressed.
  Where they list a layout that may have no Latin letters (Cyrillic, Greek, an IBus input method), plain words are
  named as at risk too; GNOME keeps no reliable record of which layout is active, so that caveat says "may". ydotool,
  which presses keys where a US layout has them, gets the caveat for characters outside ASCII. wtype hands the compositor a keymap
  with every character it types, X11's xdotool maps a spare key the same way, and Windows' SendKeys types Unicode, so
  those answer none.
- A screenshot pixel becomes a stream position through the display scale, read as the smaller ratio of screen to
  shared layout on either axis: GNOME takes the monitor's own pixels, KDE layout pixels.
- Where the portal is missing (sway and other wlroots compositors have none), keys and text go through wtype, and the
  pointer through ydotool, whose absolute move steps from the corner and so lands bent by pointer acceleration and
  scaling. A person who said no, or did not answer, is never routed around. With no way in, the error says what the
  person can do: install their desktop's portal, wtype and ydotool on wlroots, or pick an Xorg session.
- (2026-12-04) A clipboard write reads the tool's exit status. wl-copy and xclip leave a copy of themselves serving the
  text, which holds stderr open, so the answer is the exit rather than the streams closing; one that failed (no
  compositor to reach) used to report the clipboard set.
- (2026-11-24) A window id is one of the spellings the lists hand out (`isWindowId` in `parse.ts`: decimal for an HWND
  or a sway container, wmctrl's hex, cua-driver's `pid:window`), and each backend checks its own before the id reaches
  a command: Windows parses it to a number (`windowHandle`), since it once went into a double-quoted PowerShell string
  where `$(…)` runs, and sway's must be digits, since swaymsg reads `;` as a second command. Text an agent chose
  travels to PowerShell as base64 (`psText`), never as a literal.
- Linux window bounds come from `xwininfo -root -tree` where it is installed: wmctrl counts a window's frame offset
  twice under a reparenting window manager (openbox put a window 18 px too low), which cut off the top of a window's
  screenshot.
- `notice()` (Windows only) shows a banner that never takes focus or appears in a capture, and reports a global
  hotkey press; the machine uses it to pause input. `windowsSession()` says whether the sign-in screen is up, since
  keys typed then reach nothing.

## Key files

- [src/index.ts](src/index.ts) — `desktop()`: picks the backend for the current platform.
- [src/types.ts](src/types.ts) — the `Desktop` interface and the coordinate model.
- [src/windows/input-windows.ts](src/windows/input-windows.ts) — pointer and keyboard through user32 from PowerShell.
- [src/screen-tools.ts](src/screen-tools.ts) — the tools an agent drives a screen with, over one desktop and what is allowed on it.
- [src/frames.ts](src/frames.ts) — screenshots as frames: fitting, ids, and mapping points back to the desktop.
- [src/windows/native-capture.ts](src/windows/native-capture.ts) — the Windows screen, its size and monitors through `intentic-launch.exe`.
- [src/windows/elements-windows.ts](src/windows/elements-windows.ts) — a window's controls through UI Automation.
- [src/windows/notice-windows.ts](src/windows/notice-windows.ts) — the on-screen notice and its hotkey.
- [src/linux/input-linux.ts](src/linux/input-linux.ts) — Linux input: xdotool on X11; the portal, wtype or ydotool on Wayland.
- [src/linux/portal.ts](src/linux/portal.ts) — the Remote Desktop portal session: consent, restore token, its end.
- [src/linux/screenshot-portal.ts](src/linux/screenshot-portal.ts) — a Wayland screenshot through the Screenshot portal, where no tool answers.
- [src/linux/desktop-entries.ts](src/linux/desktop-entries.ts) — `.desktop` files as a launcher reads them.
- [src/linux/layouts.ts](src/linux/layouts.ts) — the characters a typed text may lose to the keyboard layout, named to the agent.
- [src/linux/dbus.ts](src/linux/dbus.ts) — the session D-Bus connection the portal session lives on.
