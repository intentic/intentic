# android

Intentic Device (`dev.intentic.device`), the Android app that connects a person's own phone or Wear OS watch to their sandbox, so the agent can work on it within the switches they set on the card and on the device, and that can hold a phone to rules the sandbox sends it.

- **Three modules, two apps.** [device/](device) is an Android library holding everything a phone does for the sandbox that
  Google Play allows: the wire, the gate, the tools, the link, pairing, Passwords and the phone's own screens.
  [control/](control) is a second one with what Play does not: the touch service, the phone's rules and the updater.
  [app/](app) is Intentic Device built on both: the launcher, Wear OS and its own push service.
- **The chat app carries the same phone.** [`_editor/android-app`](../../_editor/android-app) includes both directories as
  its `:device` and `:control` modules. The one people download from intentic.dev has them both, so a person chats with
  their agent and lends it the phone from one app. The one on Google Play has `:device` alone. Intentic Device is for a
  watch, and for a phone that keeps the Play app.
- Each app tells the library about itself through `DeviceHost`: its name, version and `build`, its
  `DeviceControl` (`PhoneControl` from `:control`, or none), the push token the sandbox wakes it with, and Wear OS if it has it. It calls `IntenticDevice.install` as its
  process starts. That builds nothing: each part (the stores, the notifier and its channels, OkHttp, the tool
  registry) is made the first time something reaches for it, so the chat app pays nothing for a person who never
  pairs. The library's resources are named `device_…` so they never shadow the carrying app's own.

```mermaid
flowchart LR
    card["Android phone card<br/>QR code with a one-time pairing"] -->|"camera opens the App Link"| pair(["PairActivity<br/>enroll, token sealed in the Keystore"])
    pair --> link["ConnectionService + LinkController<br/>outbound WebSocket, JSON-RPC"]
    fcm["FCM data message<br/>{kind: wake}"] -.->|"via the platform's push relay"| link
    link --> gate["Gate<br/>paused? switches? allow-list? ask on the phone?"]
    gate --> tools["Tools<br/>screen, files, apps, notifications,<br/>touch and type (direct only)"]
    link <-->|"describe · setScopes · ping · mcp"| daemon["Sandbox daemon<br/>phones door"]
    link <-->|"setRules · signals (direct only)"| rules["Rules<br/>held offline, by the phone alone"]
```

- **Pairing.** The card's QR code is the App Link `https://intentic.dev/phone/pair#ixp1_…`. The app also answers
  `intentic-device://pair#ixp1_…`, which the intentic.dev fallback page hands off to before the App Link is verified, and
  a pasted code. The custom scheme is the library's, so every app carrying it answers it. The App Link is declared by the
  two apps signed with the release key below, this one and the chat app's `direct` build, which are the ones intentic.dev's
  `assetlinks.json` names. The Play build of the chat app leaves it out, since on Android 11 and older one failed host would
  void every App Link an app verifies. The watch's links are Intentic Device's alone. It shows which sandbox it will join and waits for the person to confirm. Only then does it redeem the
  one-time pairing at `/system/phones/enroll`. The durable token is sealed with an AES-GCM key held in the Android
  Keystore (`SecretBox`, `KeystoreKey`). One pairing at a time.
- **The wire** is the contract's phone door (`_shared/sandbox-contract/src/protocol/doors/phone-protocol.ts`): a hello frame,
  then JSON-RPC 2.0 with the sandbox asking and the app answering `describe`, `setScopes`, `ping` and `mcp`, and in a
  build that holds rules `setRules` and `signals`. The one thing the app says unasked is `signals.ready`: something waits
  that the sandbox should ask for now. The unit tests read `_shared/sandbox-contract/golden/phone-wire.json`, the same examples the daemon's link is tested against.
  `describe`, MCP `initialize`, `ping` and `tools/list` are answered whatever is paused or switched off, since the
  sandbox lists the tools before it sends the switches. So are `setRules` and `signals`: pausing is about the agent.
- **Connection modes.** In "On demand", the default, the app connects when it is opened, when the sandbox wakes it
  through an FCM data message, or when a phone with rules has something to say. It closes again after five minutes with no
  tool call. In "Stay connected" it keeps the
  link up and comes back after a reboot. Backoff and close codes follow the shared peer rules (`peer-dial.ts`): 1008
  forgets the pairing for good, and with it every rule. FCM is optional. Without the four `intentic.fcm.*` Gradle properties the build never
  starts Firebase and reports no wake token, so the phone answers only while open or staying connected. The push
  service is each app's own (one app has one): here `WakeMessagingService`, in the chat app its notification
  service, which hands a `kind: "wake"` message to `IntenticDevice.woken`.
  A managed phone stays connected whatever was chosen, and the choice is back once it is let go.
- **The person sees and can stop it.** While connected, a foreground service (type `specialUse`) shows "Your agent is
  connected" with a Pause button. A Quick Settings tile pauses and resumes too. While paused, every tool call is refused
  with "The person paused the agent on this phone." It pauses the agent, never the phone's rules.
  A managed phone's user has no pause: see [the agent on a managed phone](#the-agent-on-a-managed-phone).
- **Enforcement happens here** (`policy/Gate.kt`). Calls are refused while paused, and before the first `setScopes`
  every switch counts as off. A switch the app does not know reads as off.
  - Each tool's switch is checked as it was last received; the last grant is persisted, so a restart enforces it.
  - Reading or acting on the screen needs the foreground app on the phone's own allow-list (read or act, optionally
    marked sensitive).
  - This app, the home screen, Settings and Android's permission screens are never actable.
  - `ask_access` only records a request and posts Allow/Deny on the phone; it never grants anything.
- **Ask on the phone first** (`confirm` on the card), in the direct flavor's touch tools:
  - `always` asks before every act;
  - `sensitive` asks before typing into a password field, and before tapping something that reads like paying,
    buying, sending money, deleting, removing or transferring;
  - `never` trusts the owner to watch.

  With `destructive` off, the agent cannot act in an app marked sensitive. An unanswered question is a no after
  60 seconds. Locking the screen and the power menu are not offered at all.
- **Two flavors.** `direct`, downloaded from intentic.dev, carries the accessibility service behind `ui_elements`,
  `ui_act` and `device` (touch and type), the [phone's rules](#rules-on-this-phone), and its own updater. `play` carries
  none of them: Google Play forbids an AI agent acting through the accessibility service, so there it reads the screen
  through MediaProjection (the person approves sharing once per session), offers no touch tools, and has no permission,
  service or receiver for rules. Facts report the flavor as `build`. The chat app has the same two flavors.
- **Wear OS.** The same APK runs on a watch (`Form`, from `FEATURE_WATCH`), the Wear OS watch card's far end. There:
  - `WatchActivity` replaces `MainActivity`: a round, crown-scrolled screen with pairing, pause, access, apps and unpair.
  - The folder and notification tools are not listed and `facts.form` is `"watch"`: Wear OS has no document picker and
    no notification-access screen.
  - Pausing is `PauseWearTile`, a tile beside the watch face (there are no Quick Settings tiles), and the connected
    notice carries an ongoing activity, so the agent's icon shows on the watch face.
  - Screenshots need the touch service: Wear OS has no screen-sharing dialog, so without it `screenCapture` is
    `"none"` and a screenshot says where to switch the service on. Settings ▸ Accessibility lists it (on Wear OS 5 under
    its class name) and an app installed over adb is not held back as a restricted setting.
  - Touch never acts in Wear OS's own settings and system packages, beside the phone's.
  - Pairing: a watch has no camera. The card's code is an `intentic.dev/watch/pair` link the phone beside the watch
    scans; `PairActivity` on the phone sends it on (`WatchHandoff`, Wear OS's `RemoteActivityHelper`) as
    `intentic-device://pair#…`, which the watch opens on its own `PairActivity` and asks its wearer. A computer can open
    the same link on the watch over adb.
  - A watch has no browser either, so the app goes on over adb (`adb install`, or the agent's `android_install`).
- **Activity log.** Every tool call is appended to a JSONL log in app storage (text arguments cut to 40 characters),
  and the app shows the last 100.
- **Passwords (autofill).** On the main screen, **Passwords** lists the owner's computers reachable from this sandbox
  (`GET /system/phones/passwords/keyrings`). **Pair** sends this phone's seal and presence keys (`POST pair`); both
  screens show fingerprints so the person can check they match. **Save passwords to** picks which online computer
  receives captures. When Intentic is the autofill app (Android's own settings), sign-in forms offer **Fill with
  Intentic**: a fingerprint or screen-lock check signs the fill request, the computer answers with a value sealed to
  this phone, and the app fills the fields. Saving runs through Android's own save confirmation (an OS rule, not
  Intentic's): after the person accepts, the password is sealed to that computer's inbox key and sent with
  `POST capture`. The phone keeps its seal private key and its ML-KEM seed (AES-GCM in the Keystore), its presence
  signing key (EC P-256 in the Keystore, one use per biometric), and pairing fingerprints — never passwords in logs.
  Post-quantum (2026-12-01): a computer listed with an `inboxPq` gets captures sealed hybrid (`hkem/1`, X25519 and
  ML-KEM-1024, `Hkem.kt`), is sent the phone's own `sealPq` at pairing (both screens then show the full fingerprint
  over the presence key, the seal key and its post-quantum half) or, paired before, in the next signed fill request;
  once it has answered a fill hybrid, a classical answer from it is refused.
- **Updater** (direct only, `update/`). On launch and once a day it reads
  `releases/latest/download/intentic-device.json` (`{version, url, sha256}`; the chat app reads `intentic.json`) from the
  GitHub releases. A newer build is
  downloaded and checked against its digest, then handed to PackageInstaller for the person to confirm.
  `.github/workflows/device-android.yml` writes that manifest beside the release's builds, and release.yml attaches it
  once the Release is cut.
- **Android 13 and later** keep an app installed from outside a store from turning on its accessibility services or
  notification access. The person must first allow it under App info ▸ ⋮ ▸ Allow restricted settings; the app's
  "Access on this phone" rows say so and open the right screens.
- **Release signing.** The release job signs the direct flavor with one key, held in the repository's Actions secrets
  `INTENTIC_DEVICE_KEYSTORE_BASE64`, `INTENTIC_DEVICE_KEYSTORE_PASSWORD`, `INTENTIC_DEVICE_KEY_ALIAS`
  (`intentic-device`) and `INTENTIC_DEVICE_KEY_PASSWORD` (the same password: a PKCS12 keystore has one). Android
  accepts an update only under the key the installed app was signed with, so this key never changes. Its certificate's
  SHA-256 is `EF:0C:A1:44:E2:A0:F0:99:49:75:0E:1D:5C:DB:8A:47:E5:1E:24:4E:D8:4D:85:0F:C8:32:A1:3A:4D:98:63:BF`.
- **App Links** verify against
  [`_site/site/public/.well-known/assetlinks.json`](../../_site/site/public/.well-known/assetlinks.json), which
  intentic.dev serves and which names that fingerprint. Until a deploy serves it, the link opens the intentic.dev page,
  which hands the code to the app's own scheme.
- **Outside the pnpm workspace.** It is a Gradle project with no node toolchain; there is no Gradle wrapper jar in the
  repository. Each Gradle build that includes `device/` and `control/` writes their output under its own `build/`, so this build
  and the chat app's never read each other's classes. The app module's namespace is `dev.intentic.device.app`, because
  the library already uses `dev.intentic.device`, so its manifests name classes in full. [scripts/gradle.sh](scripts/gradle.sh) downloads the pinned Gradle (9.6.0) once and checks its digest.
  AGP 9.4.1 (it compiles Kotlin itself), compileSdk 37, minSdk 26, targetSdk 36, JDK 17.

## Rules on this phone

The direct build can be held to rules: an app closed always or between two times, so many minutes a day, or a break after
so many minutes of scrolling. It can also be told to close apps once, for a while. What rules are, who writes them and what an agent makes of them is
[phone rules](../../docs/architecture/phone-rules.md); this is the phone's half. It keeps them alone, with no network and
no model, in [`rules/`](control/src/main/kotlin/dev/intentic/device/rules/). A phone that was never sent a rule starts none
of it.

```mermaid
flowchart LR
    policy["setRules<br/>the whole policy, numbered"] --> keeper["RulesKeeper<br/>who agreed, what holds"]
    listen["ListenService<br/>which app is in front,<br/>scrolls, taps, keys"] --> keeper
    keeper <--> engine["RuleEngine<br/>pure Kotlin, clock passed in"]
    keeper -->|"device owner"| suspend["Android suspends the app"]
    keeper -->|"otherwise"| home["Home screen, then our notice"]
    keeper --> log["SignalLog<br/>one file: queue and record"]
    log -->|"signals"| sandbox["Sandbox daemon"]
    log --> person["The phone's own screen"]
```

- **Two accessibility services, kept apart on purpose.** The touch service reads the screen for the agent and listens to
  nothing. The listening service (`ListenService`, "Intentic Device rules" in Android's settings, "intentic rules" for the
  chat app) hears which app is in
  front and that something was scrolled, tapped or typed, and cannot read the screen: `canRetrieveWindowContent` is off,
  and the text Android puts in some events is never looked at. Either works without the other.
- **A scrolling streak is only a rhythm.** It breaks after 45 seconds without a scroll, and when somebody types or taps a
  lot, which is what reading a feed does not do. It hears an app only if that app tells Android it scrolled. Lists and web
  pages do. An app that draws its own screen may say nothing, like AOSP's Calendar, and there a streak never fills: use a
  limit instead. Sideways scrolls are ignored, so a carousel that turns by itself is not a person scrolling.
- **How a closed app is kept closed** depends on whether Android made this app the phone's *device owner*
  (`adb shell dpm set-device-owner <app>/dev.intentic.device.rules.OwnerReceiver`, possible only while the phone has no
  accounts; `<app>` is `dev.intentic.app` or `dev.intentic.device`). An owner has Android suspend the app: it does not open at all, and stays so through a restart. Without that the
  person is sent to the home screen and shown which rule, until when, and "Ask for more time", which works only while the
  listening service is on.
- **A closure is a rule with a one-time term** (`Term.Once`), so what a rule can do it can: exceptions, signals, asking for
  more time. The phone announces it with its reason and what is offered instead, a link or another app, closes the apps at
  the minute it was given and opens them at the other, with no connection. Once it has begun it lasts as long as it was
  meant to by the phone's running time, so a moved clock neither ends nor stretches it.
- **Nothing managed starts by itself.** A policy with `managed: true` waits until somebody reads it on this phone and
  accepts. What they accept is the policy on their screen; one that arrives meanwhile is asked about afresh. Until then what
  held before still holds. An unmanaged phone's rules can be switched off by its user.
- **What management locks, on a device-owner phone, and nothing else:** this app and the other Intentic app, where it is
  installed, cannot be uninstalled or force-stopped (Android 11 and later) nor have their notifications switched off (Android
  13 and later), the clock and time zone stay automatic, and safe mode, another user and the factory reset in Settings are
  refused. Android
  adds one thing of its own to every phone with an owner: no work, cloned or private profile. Unpairing is refused with a
  sentence saying who can release the phone.
- **Letting go is whole, whichever way it comes:** the sandbox sends `managed: false`, the pairing is revoked, or the recovery
  code is typed under "Release this phone", which needs no network. Every app opens, every lock goes, the clock settings
  return to what they were, and this app gives up owning the phone. Owning it again takes the `dpm` command again.
- **Nothing can take the way out away.** The hash the code is checked against is stored apart from the policy, so the code
  still works on a phone that can no longer read its policy. `managed: false` counts even in a policy this version cannot
  read otherwise. Accepting and letting go are each decided by one write to storage, and a phone that loses power after it
  finishes the rest at the next start. A phone that loses power before it is where it was.
- **Keeping the services on** (`KeptServices`). An owner may not switch an accessibility service on; Android refuses it
  ("Device owners cannot update enabled_accessibility_services"). An app holding `WRITE_SECURE_SETTINGS` may, and only a
  computer can give it that (`adb shell pm grant <app> android.permission.WRITE_SECURE_SETTINGS`). With it, a managed phone
  switches the touch and listening services on when management is accepted, and back on whenever they were switched off.
  Android keeps the list of notification listeners elsewhere, so that access is given once
  (`adb shell cmd notification allow_listener`) and can be taken back in Settings, which the sandbox is told.
- **It fails closed only where it must.** Without that permission, while the listening service is off on a managed
  device-owner phone, apps under a limit or a streak stay closed, the screen says how to switch it back on, and the sandbox is
  told. Rules told by the clock alone go on as they were.
- **Never closed, whatever a rule says:** the dialler and emergency screens, the home screen, the keyboard in use, Android's
  settings and permission screens, and Intentic's own apps (`PhoneApps`).
- **Signals** are numbered within an epoch that is made up at install and again when the pairing goes. Those worth hearing now
  wake the link. The rest wait for the next connection or the hourly check-in (`CheckInJob`). What the sandbox says it kept
  is not sent again, but the last 300 stay on the phone, where its user reads them.
- **Phrases are matched here.** With notification access on, a notification is compared with the watched phrases on the phone.
  One that holds none never leaves it. One that does sends the app, the title and up to 200 characters around the phrase.

### The agent on a managed phone

On a managed phone the agent works for whoever manages it, so nothing on the phone holds it back from their side:

- Every app counts as allowed to act in, `open` opens at once instead of asking, and no act waits for a yes on the phone.
  The switches on the card still decide, and accepting management switches them all on.
- There is no pause. The switch, the tile and the notice's button are gone, and accepting ends a pause made before.
- The agent never acts in Intentic's own apps, on the home screen, in Settings or on Android's permission and install
  screens, managed or not. The user's consent and the way out are there.
- The user is told all of this on the screen they accept on, before the rules.

**What a managed phone's user can still do.** None of it is hidden from them or from us:

- Reset the phone from its recovery menu. It then goes silent, and the sandbox says so.
- Switch notification access off in Settings, one kind of this app's notifications, and, on a phone set up without the
  permission above, the listening and touch services. The sandbox is told at once. When Android lets go
  of the listening service by itself, the sandbox is told only if it has not come back within a minute.
- Put an app under a limit in half of a split screen, or in a floating picture, and touch the other app. Only the app last
  touched is counted. An app closed always or by the clock stays closed there too.
- Do the same thing in a browser, or in an app no rule names. A rule over every app but a few leaves less room.
- With USB debugging on and a computer, set the clock (`cmd alarm set-time`), which moves what a rule told by the clock
  thinks the time is until the automatic clock sets it right. `adb` is refused the rest: uninstalling, force-stopping,
  disabling or clearing this app, opening a closed app, adding a profile, taking the ownership away.

What still needs a physical phone to be sure of is in [the device checklist](../../docs/ops/phone-rules-device-test.md).

## Key files

- [device/src/main/kotlin/dev/intentic/device/DeviceHost.kt](device/src/main/kotlin/dev/intentic/device/DeviceHost.kt) — what an app carrying the library says about itself; [IntenticDevice.kt](device/src/main/kotlin/dev/intentic/device/IntenticDevice.kt) is what it calls.
- [device/src/main/kotlin/dev/intentic/device/Graph.kt](device/src/main/kotlin/dev/intentic/device/Graph.kt) — the phone's parts, each built when first reached.
- [device/src/main/kotlin/dev/intentic/device/passwords/IntenticAutofillService.kt](device/src/main/kotlin/dev/intentic/device/passwords/IntenticAutofillService.kt) — Android autofill: fill behind biometric, save to the chosen computer.
- [device/src/main/kotlin/dev/intentic/device/passwords/Seal.kt](device/src/main/kotlin/dev/intentic/device/passwords/Seal.kt) — the keyring's sealed boxes, classical and hybrid (`Hkem.kt`), tested against `_shared/sandbox-contract/golden/keyring-seal.json` and `crypto-suites.json`.
- [device/src/main/kotlin/dev/intentic/device/link/LinkController.kt](device/src/main/kotlin/dev/intentic/device/link/LinkController.kt) — dialling, hello, heartbeat watchdog, backoff, linger and close codes.
- [device/src/main/kotlin/dev/intentic/device/protocol/](device/src/main/kotlin/dev/intentic/device/protocol/) — JSON-RPC, the MCP server, enrollment, facts.
- [device/src/main/kotlin/dev/intentic/device/policy/Gate.kt](device/src/main/kotlin/dev/intentic/device/policy/Gate.kt) — the one place a tool call is allowed or refused.
- [device/src/main/kotlin/dev/intentic/device/tools/](device/src/main/kotlin/dev/intentic/device/tools/) — the tools every build shares, and their registry.
- [device/src/main/AndroidManifest.xml](device/src/main/AndroidManifest.xml) — the services, receivers, screens and permissions both apps get; [app/src/main/AndroidManifest.xml](app/src/main/AndroidManifest.xml) adds the launcher, App Links, Wear OS and the push service.
- [control/src/main/kotlin/dev/intentic/device/touch/](control/src/main/kotlin/dev/intentic/device/touch/) — the accessibility service, `ui_elements`, `ui_act`, `device`, the confirm rules.
- [control/src/main/kotlin/dev/intentic/device/PhoneControl.kt](control/src/main/kotlin/dev/intentic/device/PhoneControl.kt) — what an app carrying `:control` hands to its `DeviceHost`.
- [control/src/main/kotlin/dev/intentic/device/rules/RuleEngine.kt](control/src/main/kotlin/dev/intentic/device/rules/RuleEngine.kt) — what is closed now and until when; [RulesKeeper.kt](control/src/main/kotlin/dev/intentic/device/rules/RulesKeeper.kt) is who agreed to it and how it is let go; [DeviceOwner.kt](control/src/main/kotlin/dev/intentic/device/rules/DeviceOwner.kt) is everything this app does as the device's owner.
- [app/src/main/kotlin/dev/intentic/device/wear/](app/src/main/kotlin/dev/intentic/device/wear/) — the watch's pause tile and the phone's hand-off of a watch's pairing code.

## Commands

```sh
bash _devices/android/scripts/gradle.sh :device:testDebugUnitTest :control:testDebugUnitTest :app:testDirectDebugUnitTest :app:testPlayDebugUnitTest
bash _devices/android/scripts/gradle.sh :app:assembleDirectDebug :app:assemblePlayDebug
bash _devices/android/scripts/gradle.sh :app:assembleDirectRelease   # unsigned unless the release job's signing properties are passed
```
