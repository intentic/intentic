# An Android phone or a Wear OS watch attached to a computer

Holds for every connected computer. `<device>` is its name, as its own skill and `describe` give it; every tool below is an
`mcp__devices__…` one and takes it as `device`. "Here" and "this machine" are that computer, never the sandbox.

When the owner's phone is plugged into this machine by USB, or paired with it over wireless debugging, the
`android_*` tools drive it through adb. adb has to be installed here (Android SDK Platform-Tools), and the phone needs
Developer options and USB debugging switched on. They take the same switches as the desktop: `android_screenshot` and
`android_ui_elements` need "See the screen", `android_act` needs "Use the mouse and keyboard", `android_shell`,
`android_logcat` and `android_devices` need "Run commands", and `android_install` needs that and "Create and change
files".

The loop:

1. `android_devices`: which phones are attached, and whether each is ready. With more than one, pass `serial` to every
   other `android_*` call; without it they refuse rather than guess.
2. `android_ui_elements`: the screen's controls, each with a ref like `e4`. Tap by ref (`android_act` with `element`),
   not by coordinates: a ref is the element's own centre, a coordinate is a guess read off a shrunk image. Refs hold
   until the next listing, so list again after anything that changes the screen.
3. `android_act`: tap, double tap, long press, swipe, drag, type, press a key, go back or home, scroll.
4. Read the screenshot the action answers with before the next step. `android_screenshot` takes one on its own, with
   an id like `phone-k2-4`. Coordinates you give `android_act` are pixels in the newest one, passed with its id as
   `frame`. A desktop screenshot's id is refused there: it is another screen.

```
android_devices      → 1 Android device is attached … "serial": "R58M12ABCDE", "state": "device", "model": "SM G991B" …
android_ui_elements  → e5 EditText id=email at 328,346 [clickable focusable]
                       e9 Button "Sign in" at 328,1210 [clickable]
android_act          { action: "tap", element: "e5" }
android_act          { action: "type", text: "someone@example.com" }
android_act          { action: "tap", element: "e9" }
                     → Tapped e9 "Sign in". Phone screenshot phone-k2-4: 655×1456 …
```

Things to know:

- **"unauthorized" means the phone has not trusted this computer yet.** Ask the person to unlock the phone and accept
  the "Allow USB debugging?" prompt on it. Nothing on this side can answer it for them. "offline" means replug it.
- **Wireless debugging** (Android 11 and later): on the phone, Settings > Developer options > Wireless debugging >
  Pair device with pairing code. Then run `adb pair <ip>:<pairing port> <code>` on this machine with the code the
  phone shows, and `adb connect <ip>:<port>` with the port the Wireless debugging screen itself shows, which is not
  the pairing port. Both are `run_command` calls, and the code has to come from the person holding the phone.
- **`type` carries plain ASCII.** A newline presses Enter. Accented letters and emoji are refused by name: tap them on
  the phone's own keyboard instead.
- **Keys that lock the phone (POWER, SLEEP) are refused**, in `android_act` and in `android_shell`: nothing driving
  it from here could unlock it again.
- **`android_shell` follows the rules of `run_command`.** Deleting recursively, `pm uninstall`, `pm clear`,
  `settings put`, `svc`, `reboot` and a wipe need "Run destructive commands", and a command the owner's safety
  policy flags (a recursive delete, for one) is judged before it reaches the machine, as `run_command`'s are. Text
  typed with `android_act` is judged the same way. `svc wifi disable` over wireless debugging cuts the link you are
  using.
- **Prefer a command when there is one.** `am start -n <package>/<activity>` opens an app exactly, `pm list packages`
  lists them, `dumpsys` reads state, and `android_logcat` shows why an app crashed. Use the screen for what has no
  command.

## A Wear OS watch on this machine

A Wear OS watch is driven by the same `android_*` tools, and `android_devices` says `"form": "watch"` for it. A
watch has no USB debugging to speak of, so it is reached over wireless debugging:

- **Connecting it.** On the watch, Settings > System > About > Versions: tap Build number seven times. Then Settings >
  Developer options: ADB debugging on, Wireless debugging on, Pair new device. `adb pair <ip>:<pairing port> <code>` and
  `adb connect <ip>:<port>` follow as for a phone, with the code the watch shows; the watch and this machine have to be on
  the same Wi-Fi network.
- **It drops off.** A watch turns its Wi-Fi off while its phone is near over Bluetooth, and adb then reads it as
  offline. Ask the person to leave it on its charger, or to set its Wi-Fi to stay on, and connect again.
- **Its controls, as `android_act` drives them.** `scroll` up or down turns the crown (a scroll at an element or a
  coordinate swipes there instead). `home` always ends on the watch face, though Home itself goes back and forth
  between the face and the app list. `recents` presses the side button. A screen that has dimmed is woken before any
  input, and the answer says so.
- **Its gestures**, for `swipe`: from the left edge to the right goes back; on the watch face, left opens the tiles,
  up the notifications, down quick settings. Tiles are read like any screen, with `android_ui_elements`.
- **Links open on the phone.** An https link opened on the watch hands off to the paired phone; open an app on the
  watch itself with `am start` or from its app list.
- **A phone and a watch attached together** are two devices: pass `serial` to every call.
