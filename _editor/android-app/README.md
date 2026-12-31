# android-app

The native Android app: Kotlin views over the native core in [mobile-core](../mobile-core), with web screens for the rest.

Phone access for agents comes from the library in [_devices/android](../../_devices/android).

## Rules

- There are two builds. `play` is the Google Play one and has no accessibility service. `direct` is downloaded from intentic.dev and can hold phone rules.
- The two are signed with different keys, so one never updates the other.
- Every signing certificate people install from needs its SHA-256 in `ANDROID_APP_FINGERPRINTS` and in the site's [assetlinks.json](../../_site/site/public/.well-known/assetlinks.json), and an Android OAuth client for Google sign-in. Without the second, a PC's recovery key code opens a web page instead of the app.
- Play refuses a repeated version code. Start a new release run instead of re-running one.
- Keep `android_status` on `draft` until the app is first published. Play refuses anything else.
- A new foreground service type needs its declaration in Play Console before release.
- The session secret is wrapped by the Keystore and never backed up, so a restored phone opens signed out.
- The recovery keys of Intentic OS PCs (`recovery/`) are this phone's alone: wrapped by their own Keystore key, never backed up, and kept through signing out. Their screen opens with nobody signed in and no sandbox. Its window is FLAG_SECURE and its groups are sealed from agents and other services (`Sealed` in _devices/android). Nothing may log, copy, share, notify or put a key in an intent.
- Colours, strings, glyphs, icons, a board card's words and presses, and Sunset's pictures are generated from the web. Never edit the outputs.
- The web page the app keeps open behind its screens says what stands on the board beside the agents, the rest of an agent's menu, and what the frame shows around a sandbox (`NativeMessage` in the web's `nativeApp.ts`). The app only draws it. Add such a thing to the page's list, not to the app.
- A button that says one of the web's words wears the web's tier, and a word the web drops leaves the app. The `app-buttons`, `app-words` and `app-copies` checks in `_tools/checks` find what differs.
- Sunset, the default look, has its own colours in `values-mcc998-night`. The other dark looks share `values-night`.

## Commands

`screens.mjs` draws a screen with no phone: both schemes, a small phone with larger text, and sideways, as one labelled picture. Web pages stay blank there, and the keyboard and notifications are missing.

```sh
node _editor/android-app/scripts/screens.mjs board 'conversation --es state running'   # --list says what there is
node _editor/android-app/scripts/screens.mjs board --then 'tap New agent' --then 'type Fix the login' --looks light,dark
bash _editor/android-app/scripts/gradle.sh :app:testPlayDebugUnitTest :app:testDirectDebugUnitTest
bash _editor/android-app/scripts/gradle.sh :app:assemblePlayRelease :app:assembleDirectRelease
node _editor/android-app/scripts/theme.mjs      # also strings, glyphs, icons, standings and conversation-ids.mjs; --check fails when stale
pnpm --filter @intentic/web wallpaper:art dusk      # Sunset's pictures
node --test '_editor/android-app/scripts/**/*.test.mjs'
bash _editor/android-app/scripts/gradle.sh :app:testDirectDebugUnitTest -Pintentic.proofs   # what only Android's views prove (src/proofs)
adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewBoard   # debug build: the board from a fixture
adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewFirst --es state none   # the first run: signin, ended, none, unfinished, unread
adb shell am start -n dev.intentic.app.debug/dev.intentic.app.PreviewKeys --es state list   # recovery keys: scanned, again, list, wrong…
bash _editor/android-app/scripts/gradle.sh :app:connectedDebugAndroidTest   # accessibility checks
bash _editor/android-app/scripts/gradle.sh :app:generateBaselineProfile
```

## Key files

- [app/src/main/kotlin/dev/intentic/app/core/Core.kt](app/src/main/kotlin/dev/intentic/app/core/Core.kt): the bridge to the core.
- [app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt](app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt): where the app starts.
- [app/src/main/kotlin/dev/intentic/app/ui/Ui.kt](app/src/main/kotlin/dev/intentic/app/ui/Ui.kt): the view builder.
- [app/src/main/kotlin/dev/intentic/app/ui/Looks.kt](app/src/main/kotlin/dev/intentic/app/ui/Looks.kt): the look the app wears.
- [app/src/main/kotlin/dev/intentic/app/ui/Dusk.kt](app/src/main/kotlin/dev/intentic/app/ui/Dusk.kt): Sunset's picture behind the board.
- [app/src/main/kotlin/dev/intentic/app/recovery/RecoveryKeyActivity.kt](app/src/main/kotlin/dev/intentic/app/recovery/RecoveryKeyActivity.kt): the recovery keys a phone keeps for PCs.
- [app/build.gradle.kts](app/build.gradle.kts): builds, flavors and signing.
- [STORE-LISTING.md](STORE-LISTING.md): the Play listing and declarations.
