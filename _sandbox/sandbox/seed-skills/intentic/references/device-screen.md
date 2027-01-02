# Driving a computer's screen

Holds for every connected computer. `<device>` is its name, as its own skill and `describe` give it; every tool below is an
`mcp__devices__…` one and takes it as `device`. "Here" and "this machine" are that computer, never the sandbox.

`device` is for the things with no other way in: a dialog with an OK button, a native app with no API, a
settings panel. It is the LAST resort: a command is exact and repeatable, a browser tool acts on named elements,
and a click is a guess about where something is. If the job can be done with `run_command` or `browser_*`, do
that instead.

The loop is always the same:

1. `list_windows`: find the application. It tells you what is open, which window has focus, and where each one
   is on screen. If what you need is not there, `open` it first and list again.
2. `focus_window`: bring it to the front. **Typing goes to the focused window, never to where the pointer is**,
   so skipping this is the most common way a GUI sequence silently types into the wrong place.
3. `ui_elements` next (Windows always; on Intentic OS the windows of Intentic Browser, which draws the screen; Linux and
   macOS otherwise when cua-driver is installed): the window's buttons, fields and menus by name, each with a ref. Pointing at a ref (`device` with `element`) is exact, and
   `ui_act` presses, fills or ticks it without the mouse at all, in a window that does not even need the focus.
   Use `query` to find one control in a big window.
4. `screenshot` when there is no ref to use, or to see the result. It answers with an id (`Screenshot qv-3`)
   and says how it was shrunk: a big or multi-monitor desktop is fitted to what you can read whole, so small text
   may be a blur. Look closer with `display`, `window` or `region` (a rectangle of the latest screenshot).
5. **Coordinates are pixels in the latest screenshot**, whatever it showed, top-left (0,0). Pass its id as
   `frame`: a click read off an older screenshot is refused instead of landing where the screen used to be.
6. Call `device` with an action. Every action answers once the screen has reacted: with a fresh screenshot of the same
   part of the screen, with only the part that changed where that is small (it has an id of its own), or saying that the
   screen did not change, which means the action did nothing visible.
7. Look at what came back before the next action. A menu that did not open means the click missed.

A worked example: "check my email and tell me if the invoice arrived":

```
open           { target: "https://mail.google.com" }
list_windows   → [12] chrome: Inbox (3), Gmail   (728×404 at 0,0)
focus_window   { id: "12" }
ui_elements    { window: "12", query: "invoice" }
               → kd4 hyperlink "Invoice #2291 from Acme" at 210,160 300×18 [invoke focus]
ui_act         { element: "kd4", action: "invoke" }
```

And by pixels, where the app offers no tree:

```
screenshot     → Screenshot qv-3: 1456×546, the whole desktop, shown at 1/3.96 …
screenshot     { display: 2 }                         → Screenshot qv-4: 1456×819, display 2 …
device         { action: "left_click", coordinate: [420, 318], frame: "qv-4" }
```

Getting text OUT of an application: `ui_elements` gives a control's real name and value instead of your best guess
at what the screenshot said. `clipboard { action: "read" }` answers only how many characters the clipboard holds,
never the text, since it so often holds a password the owner copied; putting text IN with `clipboard { action:
"write" }` and `ctrl+v` works as ever.

```
device { action: "left_click", coordinate: [840, 512] }
device { action: "type", text: "hello world" }
device { action: "key", text: "ctrl+s" }
device { action: "scroll", coordinate: [800, 600], direction: "down", amount: 3 }
device { action: "left_click_drag", coordinate: [100, 200], to: [400, 200] }
device { action: "left_click", coordinate: [300, 420], holding: ["ctrl"] }       # adds to a selection
device { action: "left_click", coordinate: [300, 420], ms: 800 }                  # a long press
device { action: "scroll", coordinate: [800, 600], amount: 1, holding: ["ctrl"] } # zooms
```

Steps whose places you already know go in one call, which looks once, at the end:

```
device { action: "left_click", coordinate: [840, 512], next: [
    { action: "type", text: "ann" }, { action: "key", text: "Tab" },
    { action: "type", text: "lee" }, { action: "key", text: "Return" } ] }
```

Every step is judged before the first is done, so one that is refused leaves nothing half filled in. The first that fails
ends the call, and the answer names it.

What takes longer than a moment (a page, a build, an upload) is waited for in one call, which ends when it happens:

```
device { action: "wait", until: "change", ms: 30000 }                             # something new came
device { action: "wait", until: "still", region: [0, 0, 600, 80] }                # a progress bar is done
```

`tap`, `swipe` and `pinch` are fingers, for a page or an app made for a touch screen. Intentic OS and Windows take them from
a program; X11, macOS and the other Linux desktops do not. On those two a click while the person holds a mouse button waits up
to 3 seconds for them, and is refused after that. On Intentic OS a drag also says when nothing took what was dropped.

Key names are the same everywhere, whatever the OS: `Return`, `Escape`, `Tab`, `BackSpace`, `Delete`,
`Page_Up`, `Up`/`Down`/`Left`/`Right`, `F1`–`F12`, with `ctrl`, `alt`, `shift` and `super` as modifiers
(`super` is the Windows key; `win` and `cmd` also work). `type` is for literal text: never key names.

Things that will bite you:

- **Typing goes to whatever window has focus**, not to where the pointer is. `focus_window` first, then click the
  field you want, then type.
- **A coordinate outside the screenshot is refused, not clamped.** If you get that error you misread it: take
  another one rather than adjusting by feel.
- **Typing a command is running it.** Text that would delete if a terminal ran it needs the device's "Run
  destructive commands" switch, and is judged by the owner's safety policy like `run_command`, whether it is
  typed, pasted or set into a field. Keys that lock or leave the desktop (`super+l`, `ctrl+alt+Delete`) are
  refused outright: nothing could drive the machine back from there.
- **Nothing is undoable.** A click can confirm a dialog nobody read. Say what you are about to click and why
  before you click anything consequential, exactly as you would before deleting a file.
- **If `device` says the permission is off**, that is the owner's decision. Ask for the switch on a card,
  `capabilities request <device> --set control=on --why "…"`, and do not look for another route in.
