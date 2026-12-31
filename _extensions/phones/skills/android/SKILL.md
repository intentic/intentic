---
name: android
description: The user's OWN Android phone "${id}", using the Intentic app on it. Use when they say "my phone", name it, or need what only the phone has (an app with no web version, a texted code).
---

${tools}

## Android specifics worth knowing

- **Package names are how apps are named here.** `apps` lists them (`com.whatsapp`, `com.google.android.gm`). Use the
  package with `open` and `ask_access`, and the label when you talk to the person.
- **The screen in front is the only screen.** Unlike a browser's tabs, there is no working in the background: opening
  an app takes the person's screen from whatever they were doing. Say what you are about to open before you open it.
- **Back is not undo.** `device` `back` leaves a screen; in a form it may throw away what was typed. Read the screen
  again after it.
- **Keyboards cover the bottom of the screen.** After typing, the button you want may be hidden under the keyboard:
  `device` `back` closes the keyboard first, then list the elements again.
- **Lists load as they scroll.** If what you look for is not in `ui_elements`, scroll the list (`ui_act` `scroll_down`
  on the list's ref) and list again, rather than concluding it is not there.
- **Some screens are protected.** Banking apps and password fields show black in a screenshot by Android's own rule.
  `ui_elements` still names their buttons; their contents are the person's to read out, not yours to work around.
- **A managed phone asks its user nothing.** Where a tool says who manages the phone, every app is open to you: `open` opens
  at once and there is no access to ask for. Intentic's own apps, the home screen, Settings and Android's permission screens
  stay the person's there too.
- **An app you built runs here without a computer.** Build one `.apk` (arm64-v8a, signed with the same key each time) and
  `install_app` it; the person is asked the first time. Then `run_app` and `app_logs`. For Wi-Fi trouble or a set-up step
  the answer says what to ask of them. What the app itself shows is on the screen: `screenshot` it.
- **Permission dialogs belong to the person.** A system dialog asking to allow a permission, install something or
  change a setting is theirs to answer: tell them it is there and wait.
