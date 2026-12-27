# phones

Adds the "Android phone" and "Wear OS watch" connections, which let an agent work on a person's own phone or watch.

It holds no code. The daemon pairs the device and writes its skill, and the app on the device is built from [_devices/android](../../_devices/android). A phone can also be held to rules, such as app limits, set on its page in Devices.

## Rules

- The tool list and the rules every phone shares come from the daemon (`PHONE_TOOLS_NOTE`). Each `SKILL.md` adds only what is particular to its device.
- An agent can install and debug the apps it builds only once the phone's owner paired the app with Android's wireless debugging, from the app itself. A managed phone never offers it.
- Holding a phone to rules that its user cannot switch off needs the app to own the device. Android allows that only while the phone has no accounts.

## Managed phone

1. Factory reset it. Add no Google account or second user.
2. Turn on USB debugging.
3. With the app from intentic.dev/phone:

   ```sh
   app=dev.intentic.app   # dev.intentic.device for Intentic Device
   adb install intentic.apk
   adb shell dpm set-device-owner $app/dev.intentic.device.rules.OwnerReceiver
   adb shell pm grant $app android.permission.WRITE_SECURE_SETTINGS
   adb shell cmd notification allow_listener $app/dev.intentic.device.platform.NoticeListener
   ```

   The third keeps the accessibility services on. The last lets the agent read notifications, so leave it out if it should not.
4. Turn USB debugging off, then add the Google account.
5. Sign in as the phone's user and open **Agent on this phone**.
6. Turn **Managed** on, on the phone's page, accept it on the phone and keep the recovery code elsewhere.
7. Try the recovery code once in airplane mode, then set up again.

Releasing the phone or removing its pairing ends ownership, so steps 1 to 3 are needed again.

## Key files

- [intentic-extension.json](intentic-extension.json): the two connection cards and their setup steps.
- [skills/android/SKILL.md](skills/android/SKILL.md): what is particular to Android.
- [skills/wearos/SKILL.md](skills/wearos/SKILL.md): what is particular to a watch.
- [../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/phone.handler.ts): pairing, switches and status.
