# phones

A data-only extension that adds the "Android phone" and "Wear OS watch" connection cards, which let the agent work on a person's own phone or watch through an Intentic app on it.

```mermaid
flowchart LR
    card(["phones<br/>phone and watch cards"]) --> daemon["Daemon phone handler<br/>QR pairing · switches · wake"]
    app["The Intentic app<br/>on the phone or watch"] -->|"outbound WebSocket, JSON-RPC"| daemon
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
- The far end is the library in [_devices/android](../../_devices/android), which connects out to the sandbox, enforces the
  card's switches and its own per-app allow-list, and can be paused from the phone's Quick Settings. The chat app from
  intentic.dev carries all of it. Intentic Device is the same without the chat: for a watch, and for a phone whose chat
  app came from Google Play.
- Signed in to the chat app, nobody scans anything: "Agent on this phone" in its menu makes the card and pairs the phone in
  one step. The QR code is for a phone that is not signed in.
- A phone can also be held to [rules](../../docs/architecture/phone-rules.md): apps closed at night, minutes a day, a break
  from scrolling. The phone's page in Devices sets them. For most rules the app needs only the accessibility access it
  asks for. A **managed** phone, whose rules and agent its user cannot switch off, needs the app to own the device, below.
- [skills/android/SKILL.md](skills/android/SKILL.md) is templated per connected phone; the tool table and the rules
  every phone shares come from the daemon (`PHONE_TOOLS_NOTE`).

## Setting up a managed phone

Android gives an app ownership of a device only while the device has no accounts, which in practice means right after a
factory reset. It is done once, with a cable and a computer that has `adb`:

1. Reset the phone, and set it up without adding a Google account or a second user.
2. Switch on USB debugging (Settings ▸ About phone, tap the build number seven times; then Developer options).
3. Download the app from intentic.dev/phone on the computer, and run:

   ```sh
   app=dev.intentic.app   # dev.intentic.device for Intentic Device
   adb install intentic.apk
   adb shell dpm set-device-owner $app/dev.intentic.device.rules.OwnerReceiver
   adb shell pm grant $app android.permission.WRITE_SECURE_SETTINGS
   adb shell cmd notification allow_listener $app/dev.intentic.device.platform.NoticeListener
   ```

   The second answers "Success", or says which account or user is in the way. The third lets the app switch its own
   accessibility services on and keep them on, which Android otherwise leaves to the phone's user. The last lets the
   agent read notifications; leave it out if it should not.
4. Switch USB debugging off and add the Google account.
5. Sign in to the app as the person who will use the phone, and open "Agent on this phone" in its menu to connect it.
6. In the sandbox, switch **Managed** on, on the phone's page, and accept it on the phone. Keep the recovery code
   somewhere other than the phone.
7. Before relying on it, try the recovery code once with the phone in airplane mode, and set the phone up again.

Without the third command the two services are switched on by hand under Settings ▸ Accessibility, and the phone's user can
switch them off again. Where they are greyed out, open App info for the app first and choose "Allow restricted settings" in
its menu: Android asks for that of an app not from a store.

Switching **Managed** off, or typing the recovery code on the phone, gives everything back: ownership ends, apps open
and the app can be removed. So does removing its pairing, or pairing it anew. Managing it again needs steps 1 to 3 again.

## Letting somebody else's assistant look after the phone

On a phone that is managed for its user, whoever manages it usually also writes how their assistant behaves:

1. Invite the person to the sandbox with access to their assistant only, and name them as the phone's user on its page.
2. Under People & access, open the person and press **New guide** by **Their assistant**. It makes a role that reaches the
   phones they carry and runs no commands, and gives it to their assistant.
3. Press **Edit role**, or tell the assistant in its chat, what the plan is: what is expected, what to encourage, how to
   speak.
4. In Automations, add one with the source **Phones** that sends the phone's signals to that person's assistant.

What follows from it is in [phone rules](../../docs/architecture/phone-rules.md#whose-assistant-it-is).

## Key files

- [intentic-extension.json](intentic-extension.json) — the card, its download link and guide.
- [skills/android/SKILL.md](skills/android/SKILL.md) — what is particular to Android, under the shared tool note.
- [skills/wearos/SKILL.md](skills/wearos/SKILL.md) — what is particular to a Wear OS watch, and pairing one through adb.
- [../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts) — pairing, switches and connection status for a `phone` card.
