# android-app

The native Android app `dev.intentic.app`: Kotlin views over the Rust core in [../mobile-core](../mobile-core), replacing the Trusted Web Activity this package started as.

- **Kotlin draws; the core does everything else.** The app sends the core requests and observes its events through
  `Core` (`core/Core.kt`). Both cross as JSON in the shapes `core/Messages.kt` declares. That file is generated from the
  Rust by typeshare and never edited here. Every Gradle build also builds the core with cargo-ndk, for arm64 and
  x86_64, in the release profile.
- **The core's state, kept once.** The core says each part of its state whole (session, sandboxes, board, link),
  once as it boots and again on every change. `state/AppState.kt` listens from before the start and keeps the latest of
  each, so a screen that opens later still has them. The one activity shows sign-in or the board from the session, and
  holds the system's starting window until the first Session event, so neither flashes past the other.
- **Views built in code.** There are no layout files and no Compose: `ui/Ui.kt` is the vocabulary every screen uses.
  The theme is the platform's Material one, since the app draws its own chrome and so needs no AppCompat.
- **Three ways in, as on the web.** Google's sheet through Credential Manager asks for an ID token minted for the web
  client id, which the build reads from `_tools/constants/src/index.ts`. Google answers only if `dev.intentic.app` is
  registered as an Android OAuth client in that client's Google Cloud project, once per signing certificate: the debug
  key, the upload key, and Play's app-signing key. Until the owner registers them, the sheet fails. An emailed
  six-digit code works without that. "Continue in your browser" is the desktop app's PKCE (proof key) handoff: the web's
  `/desktop-auth` signs in in a Custom Tab and comes back on `intentic://auth`. The verifier the app kept is what makes
  that link worth anything.
- **Google's proof opens the sandboxes, too.** A sandbox its owner bound with Google signs the owner in only with a
  Google ID token, which lives an hour. When the core needs a fresh one it says `GoogleTokenWanted`, and
  `auth/GoogleRefresh.kt` asks Credential Manager for one (authorized accounts, auto-select) once one of the app's
  screens is in front, holding the ask until then. With one of the phone's accounts signed in here before, Google
  picks it and shows "Signing in as" for a moment; with several, it shows its chooser. When it gives nothing, the
  sandbox says that signing in again with Google opens it.
- **A conversation is drawn the way the spike measured it.** The core renders each row to one string plus style spans
  (`Core.row`). A pool of background threads turns those into styled `StaticLayout`s ahead of the scroll, and a plain
  `View` replays them, so binding a row is an array read. `Event.Rows` tells the list exactly which rows moved. A
  streamed row is rebuilt on the main thread, once per frame however many patches reach it. On the background threads
  it landed frames late on a Galaxy S10's little cores, and a thread of its own cost a third more CPU for the same frames.
  A long press opens the row's menu (`conversation/MessageMenu.kt`): its Select swaps the row for a selectable
  `TextView` over the same text, for copying. It breaks lines as the drawn row does and the row keeps its top, and the
  list leaves its place alone when that view takes focus, which for a tall row had scrolled it hundreds of pixels.
- **A row is pieces, presses and glyphs** (`conversation/RowCache.kt`, `RowView.kt`). Most of a row is one layout
  wrapped at the list's width; a code block, a tool's output and a table are laid out unwrapped and scroll sideways
  under a finger, and a code block has a Copy in its corner. A tap on a press span opens or folds a part of the row
  (the row keeps its top where it was, as on the web), follows a link (a Custom Tab), opens a file in the web's
  Workspace or another conversation, or sets "Always show steps". An icon span draws one of the web's glyphs, which
  `scripts/glyphs.mjs` turns from `_editor/ui`'s icon pack into vector drawables and `Glyphs.kt`. TalkBack hears a
  row's presses and copies as its actions. The app tells the core its language, steps setting and time zone
  (`RowSettings`) before it asks for a conversation.
- **Around the rows, the web's phone conversation.** The bar (`ChatHeader.kt`) has the title that opens the Chats sheet,
  the status glyph, Chat | Changes (Changes is the web's own screen) and the session sheet (`SessionSheet.kt`:
  reactions, Land now, Rename, the session's name, how it lands, whether it asks first, auto-approve, notifications,
  Archive or Restore, Discard). Over the composer the dock (`AskDock.kt`) holds the strips (archived, a wall the turn
  keeps hitting, Continue, jobs left running, work ready to land, an edit under way) and every card waiting on a person,
  answered there with the web card's full choices (`AskCards.kt`). In the transcript a waiting card shows only Answer,
  which opens the dock on it. A row's menu offers Edit, Fork, Fork chat only, Rewind and Read aloud (the phone's own
  voice). The core reads all of it (`SessionFacts`, `Asks`, `MessageActions`) from the board and the open rows.
- **The composer is the web's, at phone width** (`conversation/Composer.kt`). Under the words: Attach (Android's
  chooser, with the camera beside the phone's files), the model with Auto and each provider's accounts, effort, the
  choices set for this message as chips, Shared or Private before the first message, and More (agent mode, where it
  runs, start from, acts as, land when done), each a bottom sheet. Typing `/` lists the commands, those the web answers
  itself answered here too (`ComposerText.kt`, `LocalCommand`); `@` lists the settings, then the workspace's files.
  Dictation is Android's own speech recognizer, one utterance into the box: not the web's hands-free talk. Send later
  books the message at once with its time, or to go after another agent's work lands. Every choice rides `Send` as
  one `SendOptions`; the core keeps the draft per conversation and uploads each staged file as soon as it is picked.
- **The board reads as the web's phone board.** A card draws what the web's compact card draws, from verdicts the core
  ported (`BoardCard`): its progress ring, its title, a live elapsed clock while a turn runs or its age otherwise, its
  standing in the web catalog's words, the line its last turn failed on, the step it is on, Land now on work ready to
  land, its reactions, and the agents it started in a tray under it. Each clock moves the moment it changes, not once a
  minute from when the board opened. A long press is the card's menu (`board/CardMenu.kt`, after the web's
  `cardMenu.ts`), and a swipe left archives it (restores it, in the archive) with an Undo along the foot. The header
  filters by title, id or what was said in the chats (the daemon's search), with match case, and offers Everyone / Mine
  on a shared sandbox. The Finished lane carries Clear and the archive's door. The ⋮ menu is the web's phone Menu page
  and account panel in one sheet: the address, the sandboxes, the open sandbox's web screens, the account's pages.
- **Everything else is the web, in one WebView.** Workspace, Messages, Run, Terminal, the sandbox hub, capabilities,
  devices, browsers, the account's settings and Recently deleted, Home with its Add sandbox dialog, and an agent's
  Changes are the web editor's own screens (`web/`). One WebView is made after the board's first frame
  and moved into each web screen, so only the first of them loads a page. The page runs in `?embed=native` mode
  (`_editor/web`: `app/environments/nativeApp.ts`, and `router/nativeHandoff.ts` for `intenticEmbed`). It hands back
  routes the app draws, and it talks to the app through a message listener that only its own origin can reach. The core lends the WebView its sessions: the platform cookie, and a
  daemon session per sandbox.
- **Preview builds.** Every build but `release` carries `src/preview` (`debug`, `bench`, and the Baseline Profile
  plugin's own builds). It holds the board filled from a fixture, the conversation over the spike's fixture (the core
  opens and streams it itself, `OpenFixture`), the core's specimen of every kind of row (`--ez specimen true`), a web
  screen against a local demo of the editor, and the app's own look.
  `bench` is the release build with its own id (`dev.intentic.app.bench`) and the debug key, since a debuggable
  build's frame times say nothing about the one people get. Its conversation preview takes the spike bench's extras
  and logs `SPIKE_READY`, so `../android-native/bench` can time the real app as one more arm. With `--ez new true` it is
  a new conversation instead, for its composer's opening choices; its model picker reads a fixed list there.
- **A cold start waits for neither the Keystore nor the core.** Unwrapping the secret took 12–15 ms on a Galaxy S10, and
  49 ms on first launch, when the key is made. The core's library loaded and started in 5 ms. Both run on a thread of
  their own.
- **Colours, strings and glyphs come from the web, not by hand.** `scripts/theme.mjs` evaluates every semantic role in
  `_editor/ui`'s `semantic-colors.css` (oklch and `color-mix()`, as a browser would) into `values/` and `values-night/`
  `colors.xml`. `scripts/strings.mjs` copies the catalog keys `strings.keys` lists into `strings.xml` in all five
  languages, and those `../mobile-core/words.keys` lists into the core's `catalog.rs` for the rows it words itself.
  `scripts/glyphs.mjs` draws the icons rows use. The outputs are committed. CI fails when they are stale, and rerunning
  the script is the fix.
- **Placeholders are numbered in English's order.** `{name}` becomes `%1$s`, `%2$s`… in the order the names first
  appear in the English message, so a call passes the same arguments whichever order a translation uses. A plural's
  quantities come from the web's own plural rules, applied to one sample count per CLDR (Unicode's locale data)
  category, so Polish gets `one`/`few`/`many` exactly where the web picks its three forms.
- **The core's secret never touches disk unwrapped.** The 32 bytes that seal the core's sessions are wrapped by an
  Android Keystore key and kept in `noBackupFilesDir`. A backup restored onto another phone carries the store but not
  the secret, so it opens signed out instead of failing.
- **Signing.** A local release build signs with the debug key. `mobile-release.yml` injects the upload key with
  `-Pandroid.injected.signing.*` and stamps the version code with its run number plus one. Play's API cannot upload to
  an app that has never had a build, so the first bundle (versionCode 1) went up by hand in Play Console, and the
  offset keeps the workflow's first run above it.
- **Passkeys and App Links rest on the web's asset links.** `app.intentic.dev/.well-known/assetlinks.json` is rendered
  by the web container from `ANDROID_APP_FINGERPRINTS`; the repository keeps no template of it. Release note: that
  variable needs the SHA-256 of every certificate that signs a build people install. That means Play's app-signing key,
  plus the upload key for builds sideloaded from CI. The app hands the core its passkey origin,
  `android:apk-key-hash:` and the base64url SHA-256 of its own signing certificate (`auth/PasskeyOrigin.kt`). A sandbox
  that asks for a passkey shows "Use passkey" (or "Add a passkey") over the board. Tapping it runs the ceremony through
  Credential Manager with the options the core fetched (`auth/Passkeys.kt`), and the core reconnects once it went
  through. A link to `https://app.intentic.dev/agents/<id>` opens that conversation natively, and so does the web app's
  own form of it, `/s/<sandbox>/agents/<id>` (or `/home/<sandbox>/…`), on the sandbox it names: by its name and the tail
  of its id (`intentic-zi4n3i`), read back to the id against the account's sandboxes (`web/SandboxSegment.kt`), or by
  its whole id. A link to one of its
  pages, or to its changes, opens the WebView over it.
- **Every row is one stop for TalkBack.** A conversation row reads its text, and a board card its title, standing,
  clock, failure, step and checklist; its Land now, reactions and tray rows are stops of their own, and its long press
  is named Menu. A waiting card's Answer follows its text. Touch targets are at least 48 dp, and lane titles are headings.
  `src/androidTest` runs Accessibility Scanner's checks (espresso-accessibility) over sign-in, the board and a
  conversation. TalkBack itself was not run: turning it on is a system setting.
- **A Baseline Profile ships in every build.** `baselineprofile/` records it on a Gradle-managed Android 14 emulator
  (recording needs Android 13 or root). It covers a cold start, the conversation over the spike's fixture opened,
  scrolled and streaming, and the board. The profile is committed under `app/src/main/baselineProfiles`, and
  `profileinstaller` installs it where the store has not. `benchmark/` times the `bench` build on a phone with
  Macrobenchmark, each test with only the JIT and with the profile. On a Galaxy S10 (Android 12) the two were within
  noise of each other. A cold start to the first frame with rows took 271 ms without the profile and 272 ms with it
  (median of 10). Frame CPU time at P50 was 5.9 and 5.8 ms flinging through rows, and 12.8 and 12.6 ms while rows
  streamed in. The app's own code is a small part of either: the framework is compiled ahead of time already, and the
  core is native.
- **Bundled type.** Public Sans and JetBrains Mono ship as one variable TTF each, under the SIL Open Font License
  (`app/src/main/assets/licenses`). They add about 200 KB to the APK compressed. `store-icon-512.png` is the Play
  listing's icon; the launcher icon is a vector traced from it.

## Key files

- [app/src/main/kotlin/dev/intentic/app/core/Core.kt](app/src/main/kotlin/dev/intentic/app/core/Core.kt) — the JNI
  binding and the typed `send` and `observe` on top of it.
- [app/src/main/kotlin/dev/intentic/app/state/AppState.kt](app/src/main/kotlin/dev/intentic/app/state/AppState.kt) —
  the core's state as the screens read it.
- [app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt](app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt) —
  sign-in or the board, and where the browser's sign-in comes back.
- [app/src/main/kotlin/dev/intentic/app/ui/Ui.kt](app/src/main/kotlin/dev/intentic/app/ui/Ui.kt) — the Views-in-code
  builder.
- [app/build.gradle.kts](app/build.gradle.kts) — the app, its release signing, and the cargo-ndk task.
- [scripts/theme.mjs](scripts/theme.mjs), [scripts/strings.mjs](scripts/strings.mjs) and
  [scripts/glyphs.mjs](scripts/glyphs.mjs) — the colour, string and glyph generators; [strings.keys](strings.keys)
  lists the messages the app shows.
- [baselineprofile/](baselineprofile/) and [benchmark/](benchmark/) — the Baseline Profile's recording and the
  Macrobenchmark tests.

## Commands

```sh
bash _editor/android-app/scripts/gradle.sh :app:testDebugUnitTest :app:assembleRelease   # pinned Gradle, no wrapper
node _editor/android-app/scripts/theme.mjs      # colors.xml from the web's CSS; --check fails when stale
node _editor/android-app/scripts/strings.mjs    # strings.xml (and the core's catalog.rs) from the web's catalogs; --check
node _editor/android-app/scripts/glyphs.mjs     # the rows' glyphs from the web's icon pack; --check fails when stale
node --test '_editor/android-app/scripts/**/*.test.mjs'
bash _editor/mobile-core/scripts/messages.sh    # core/Messages.kt from the core's messages
adb shell am start -n dev.intentic.app/.PreviewBoard   # debug build, once the app has started: the board from a fixture; --es link passkey
bash _editor/android-app/scripts/gradle.sh :app:connectedDebugAndroidTest   # accessibility checks on a phone
bash _editor/android-app/scripts/gradle.sh :app:generateBaselineProfile     # records the profile on an emulator
ANDROID_SERIAL=<phone> bash _editor/android-app/scripts/gradle.sh :benchmark:connectedBenchAndroidTest \
  -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true             # start, scroll, stream timings
# Before Android 14 Macrobenchmark reinstalls the app per test; where an install stalls, compile it yourself and run
# each benchmark once as it stands (-m verify for no profile; profileinstaller's INSTALL_PROFILE broadcast, then
# -m speed-profile, for the profile):
adb shell am instrument -w -e compilation ignore -e targetAppId dev.intentic.app.bench \
  dev.intentic.app.benchmark/androidx.test.runner.AndroidJUnitRunner
bash _editor/android-app/scripts/gradle.sh :app:assembleBench   # the release build plus the previews
adb shell am start -S -W -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ei rows 2000 --ez stream true
adb shell am start -S -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ei rows 200 --ez asks true  # the dock
adb shell am start -S -W -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ez specimen true   # every row kind
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewLook --es theme dark   # or light, or system
pnpm -C _site/demo dev --port 47148      # the editor's demo for the web screens; in another shell:
adb reverse tcp:47148 tcp:47148
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewWeb --es web http://127.0.0.1:47148/demo --es path /workspace
```
