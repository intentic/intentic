# phones

A data-only extension that adds the "Android phone" and "Wear OS watch" connection cards, which let the agent work on the owner's own phone or watch through the Intentic Device app.

```mermaid
flowchart LR
    card(["phones<br/>phone and watch cards"]) --> daemon["Daemon phone handler<br/>QR pairing · switches · wake"]
    app["Intentic Device<br/>on the owner's phone or watch"] -->|"outbound WebSocket, JSON-RPC"| daemon
    daemon --> skill["android or wearos SKILL.md<br/>per connected device"]
    skill --> agent["Agent turn"]
```

- For what only the phone has: an app with no web version, a code that arrives as a notification, a photo or a file on
  it. The agent acts on the phone's screen in the apps the owner allows, and the phone shows when it is connected.
- Holds no code. The manifest declares two `phone`-kind cards (`android`, `wearos`) with their download links and setup
  steps; the daemon's generic peer handler pairs the device through a QR code and writes the skill.
- A watch has no camera, so the Wear OS card's QR code is an `intentic.dev/watch/pair` link: the phone beside the watch
  scans it, and Intentic Device on that phone sends the code on to the watch, which asks its wearer before it pairs.
  The same app runs on both; on a watch it answers no folder or notification tools.
- The far end is the app in [_devices/android](../../_devices/android), which connects out to the sandbox, enforces the
  card's switches and its own per-app allow-list, and can be paused from the phone's Quick Settings.
- A phone can also be held to [rules](../../docs/architecture/phone-rules.md): apps closed at night, minutes a day, a break
  from scrolling. The phone's page in Devices sets them. For most rules the app needs only the accessibility access it
  asks for. A **managed** phone, whose rules its user cannot switch off, needs Intentic Device to own the device, below.
- [skills/android/SKILL.md](skills/android/SKILL.md) is templated per connected phone; the tool table and the rules
  every phone shares come from the daemon (`PHONE_TOOLS_NOTE`).

## Setting up a managed phone

Android gives an app ownership of a device only while the device has no accounts, which in practice means right after a
factory reset. It is done once, with a cable and a computer that has `adb`:

1. Reset the phone, and set it up without adding a Google account or a second user.
2. Install Intentic Device from the card's download link.
3. Switch on USB debugging (Settings ▸ About phone, tap the build number seven times; then Developer options).
4. On the computer: `adb shell dpm set-device-owner dev.intentic.device/.rules.OwnerReceiver`. It answers "Success", or
   says which account or user is in the way.
5. Switch on "Intentic Device rules" under Settings ▸ Accessibility. It hears which app is in front, which every rule that
   counts minutes needs. Android does not let an owner switch it on. Where it is greyed out, open App info for Intentic
   Device first and choose "Allow restricted settings" in its menu: Android asks for that of an app not from a store.
6. Switch USB debugging off, add the Google account, and pair the phone with its card.
7. Switch **Managed** on, on the phone's page, and accept it on the phone. Keep the recovery code somewhere other than
   the phone.
8. Before relying on it, try the recovery code once with the phone in airplane mode, and set the phone up again.

Switching **Managed** off, or typing the recovery code on the phone, gives everything back: ownership ends, apps open
and the app can be removed. So does removing its pairing, or pairing it anew. Managing it again needs steps 1 to 4 again.

## Key files

- [intentic-extension.json](intentic-extension.json) — the card, its download link and guide.
- [skills/android/SKILL.md](skills/android/SKILL.md) — what is particular to Android, under the shared tool note.
- [skills/wearos/SKILL.md](skills/wearos/SKILL.md) — what is particular to a Wear OS watch, and pairing one through adb.
- [../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts) — pairing, switches and connection status for a `phone` card.
