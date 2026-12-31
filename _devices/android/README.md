# android

Intentic Device, the Android app that lets your sandbox's agent work on your phone or Wear OS watch, within the switches you set.

`device/` is what Google Play allows: pairing, the connection, the tools and Passwords. `control/` adds what it does not: touch, installing apps the agent builds, phone rules and the updater. `app/` is the app. The [chat app](../../_editor/android-app) includes both libraries.

## Rules

- The phone enforces every switch itself (`policy/Gate.kt`). Until the sandbox sends them, all count as off.
- The `play` build has no accessibility service: Google Play forbids an agent acting through it. Only `direct` can touch and type, install apps and hold phone rules.
- Installing apps runs as Android's shell user, which could do anything to any app. So the agent gets three tools that reach only its own apps, never a command line, and none of them on a managed phone.
- Wireless debugging opens a port to the Wi-Fi, so the app has it on only while the agent uses it.
- Phone rules are kept by the phone alone, offline. Pausing stops the agent, never the rules.
- A person watching from the editor has two switches of their own, apart from the agent's. The app serves its screen as a computer's `intentic-remoted` does, over an uplink that closes a minute after the last viewer.
- Without Android's own sharing approved, a viewer gets the touch service's stills, a few a second. `play` has no such service, so there it waits for the approval.
- A managed phone's user cannot pause the agent, and is told so before accepting.
- Releases are signed with one key that must never change, or installed apps cannot update. Its fingerprint is in [assetlinks.json](../../_site/site/public/.well-known/assetlinks.json), which pairing links rely on.
- A copy built from source is signed with another key, so it says so instead of offering updates. The updater knows the release key from `UpdateManifest.SIGNER`.
- No agent reads what an app sealed with `platform/Sealed.kt`, such as a PC's recovery key in the chat app. From Android 14 Android itself keeps it from the touch service. Below 14 the service skips a sealed node and everything under it. While one is on screen, the service takes no screenshot and reads nothing of the chat app. That last guard knows only screens in its own process, so the standalone app's service has the first two and FLAG_SECURE.
- Library resources are named `device_…` so they never shadow the chat app's.
- A Gradle project outside the pnpm workspace, with no wrapper jar: use `scripts/gradle.sh`.
- What still needs a real phone to check is in the [device checklist](../../docs/ops/phone-rules-device-test.md).

## Key files

- [device/src/main/kotlin/dev/intentic/device/DeviceHost.kt](device/src/main/kotlin/dev/intentic/device/DeviceHost.kt): what a carrying app provides.
- [device/src/main/kotlin/dev/intentic/device/policy/Gate.kt](device/src/main/kotlin/dev/intentic/device/policy/Gate.kt): the one place a call is allowed or refused.
- [device/src/main/kotlin/dev/intentic/device/link/LinkController.kt](device/src/main/kotlin/dev/intentic/device/link/LinkController.kt): the connection.
- [control/src/main/kotlin/dev/intentic/device/debug/DebugTools.kt](control/src/main/kotlin/dev/intentic/device/debug/DebugTools.kt): installing, starting and reading the logs of the agent's apps.
- [device/src/main/kotlin/dev/intentic/device/remote/Mirror.kt](device/src/main/kotlin/dev/intentic/device/remote/Mirror.kt): the screen, for the people watching it.
- [control/src/main/kotlin/dev/intentic/device/remote/LiveTouch.kt](control/src/main/kotlin/dev/intentic/device/remote/LiveTouch.kt): their pointer, as a finger.
- [control/src/main/kotlin/dev/intentic/device/rules/RuleEngine.kt](control/src/main/kotlin/dev/intentic/device/rules/RuleEngine.kt): what is closed and until when.

## Commands

```sh
bash _devices/android/scripts/gradle.sh :device:testDebugUnitTest :control:testDebugUnitTest :app:testDirectDebugUnitTest :app:testPlayDebugUnitTest
bash _devices/android/scripts/gradle.sh :app:assembleDirectDebug :app:assemblePlayDebug
```
