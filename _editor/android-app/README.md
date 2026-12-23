# android-app

The native Android app `dev.intentic.app`: Kotlin views over the Rust core in [../mobile-core](../mobile-core), replacing the Trusted Web Activity this package started as.

- **Kotlin draws; the core does everything else.** The app sends the core requests and observes its events through
  `Core` (`core/Core.kt`). Both cross as JSON in the shapes `core/Messages.kt` declares. That file is generated from the
  Rust by typeshare and never edited here. Every Gradle build also builds the core with cargo-ndk, for arm64 and
  x86_64, in the release profile.
- **The core's state, kept once.** The core says each part of its state whole (session, sandboxes, board, link),
  once as it boots and again on every change. `state/AppState.kt` listens from before the start and keeps the latest of
  each, so a screen that opens later still has them. The one activity shows sign-in or a shell from the session, and
  holds the system's starting window until the core has said who is signed in and which sandbox is open
  (`Snapshot.settled`), so no screen flashes past another.
- **Assistant only is one conversation, not a smaller board** (`shell/AssistantShell.kt`). On a sandbox where the user's
  access is their assistant and nothing else, the app is that conversation: no board, dock, New agent, Chats sheet or
  sandbox tools, all of which the sandbox would refuse. The core says which sandboxes those are (`SandboxRow.access`),
  and `MainActivity` picks the shell from the open one at every state it says, so changing sandbox, a cold start
  offline, and an access that changes while the app is open all go through one place (`Snapshot.face`). A guest's
  sandbox that has not said yet shows neither shell, only that it is loading. A user in one sandbox sees no sandbox
  named; in several, the bar names it and opens the sandbox sheet, without its Add.
  - It is the conversation every other agent has. `ConversationScreen` is that screen as a view, which
    `ConversationActivity` holds over the board and this shell holds as its root. What the access cannot use is left
    out: the composer's model, effort, More, seal, `@` list and the commands that pick them (its `ASSISTANT` form, as
    the web's composer draws for a guest), the message menu's forks, the dock's Land, Review and way out into a new
    chat, and a row's links to other conversations and files.
  - The bar (`AssistantBar.kt`) has one menu: Your phone (the web's `/phones`, where the phone's rules are), Account (the
    web's `/settings`) and Sign out. Both pages open in the shared WebView.
  - Before anything was said the conversation is a line of greeting over the composer, and the first message opens it.
  - A link, a share or a page's offered words that would open another conversation or the New agent sheet come here
    instead, words and files into the box.
- **Views built in code.** There are no layout files and no Compose: `ui/Ui.kt` is the vocabulary every screen uses.
  The theme is the platform's Material one, since the app draws its own chrome and so needs no AppCompat.
- **Three ways in, as on the web.** Google's sheet through Credential Manager asks for an ID token minted for the web
  client id, which the build reads from `_tools/constants/src/index.ts`. Google answers only if `dev.intentic.app` is
  registered as an Android OAuth client in that client's Google Cloud project, once per signing certificate: the debug
  key, the upload key, Play's app-signing key, and Intentic Device's release key for the `direct` flavor. In a build
  signed with a certificate that is not registered, the sheet fails. An emailed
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
  under a finger. A code block is the mock's `.code`: the well's ground (the `terminal` role), 12 dp corners and the
  subtle rule round them, its tokens in the look's syntax colours (`syntax_*`, the mock's keyword, string, function and
  number inks and the web chat's comment green). The core marks each token's role (`Spans.SYNTAX`), never a colour, so
  the light and dark looks colour the same row; inline code stands on the boring button's wash, as the mock's does. A
  code block's Copy is the mock's: a copy glyph at its top right over a fade into the block's own ground, drawn on the
  row's canvas, and its longest line scrolls out from under it. A tap on a press span opens or folds a part of the row
  (the row keeps its top where it was, as on the web), follows a link (a Custom Tab), opens a file in the web's
  Workspace or another conversation, or sets "Always show steps". An icon span draws one of the web's glyphs, which
  `scripts/glyphs.mjs` turns from `_editor/ui`'s icon pack into vector drawables and `Glyphs.kt`. TalkBack hears a row's
  presses and copies as its actions. The app tells the core its language, steps setting and time zone (`RowSettings`)
  before it asks for a conversation.
- **Around the rows, the approved mock's conversation.** The bar (`ChatHeader.kt`) has back, the agent's progress ring
  (the board's, its tray's count inside, saying the status to TalkBack), the title that opens the Chats sheet, what
  the agent changed as `+64 −12` (a press opens the web's Changes) and the session sheet (`SessionSheet.kt`:
  reactions, Land now, Rename, the session's name, how it lands, whether it asks first, auto-approve, notifications,
  Archive or Restore, Discard). The bar lies over the rows (`Reading.kt`), which are padded under it once: it slides
  away as the list scrolls toward newer rows and comes back on any scroll toward older ones, at the top, and whenever
  the list follows its bottom. The list follows its bottom until the person's own scroll toward older rows lets go of
  it, or a press takes them to a row (`Follow.kt`); the keyboard opening and closing, a turn and a rotation keep it at
  the foot. Under it the prompt of the turn being read stays pinned on one line (a press opens it whole or goes to it;
  the core says where a row's turn starts, `Core.turnStart`), and away from the bottom "↓ 3 new" goes back there. Over
  the composer the dock (`AskDock.kt`) holds one-line strips (archived, a wall the turn keeps hitting, Continue, jobs
  left running, an edit under way) above the deck (`AskDeck.kt`): every card waiting on a person one at a time, with
  its place ("1 of 3") and ‹ ›, swiped sideways, the next sliding in once one is answered, and work ready to land as
  its last card (Review, Land now). A press on its head folds it. A plan says its title once: the core drops a body's
  first line that is the title. A card's body with the web card's full choices is `AskCardView.kt`, for any screen
  that answers one. In the transcript a waiting card shows only Answer, which opens the deck on it. A row's menu
  offers Edit, Fork, Fork chat only, Rewind and Read aloud (the phone's own voice). The core reads all of it
  (`SessionFacts`, `Asks`, `MessageActions`) from the board and the open rows. An agent's message also offers Report
  (2026-12-23), which Google Play asks of every app that shows what an AI wrote: one press on a reason mails the message
  and the person's address to the platform's operators (`me.reportMessage`), who keep no other copy.
- **The composer is the web's, at phone width** (`conversation/Composer.kt`). Under the words, as the mock's toolbar:
  the model as its provider's glyph alone in the web's link ink (`_tools/constants`' logos through `scripts/glyphs.mjs`,
  `ProviderMarks.kt`; the core says each provider's mark), effort as the web's rungs (`ComposerRungs.kt`: the provider's
  ladder from the core, lit up to the effort in force, drawn in one view), the choices set for this message as glyph
  chips, then Attach (Android's chooser, with the camera beside the phone's files) and More (agent mode, where it runs,
  start from, acts as, land when done). The glyph opens the model sheet (Auto and each provider's accounts), the rungs
  the effort sheet, which ticks the tier the rungs light (for a new agent the web's starting Extra high), as the web's
  picker does; Shared or Private shows before the first message. Each press is 42 dp with 13 dp corners, and nothing in
  the row changes width as the model or effort does. At the end one action: the mic while the box is empty, send once it
  has words, stop while a turn runs and the box is empty, and send (which steers) with words during a turn; Send later
  is the caret beside send. Typing `/` lists the commands, those the web answers itself answered here too
  (`ComposerText.kt`, `LocalCommand`); `@` lists the settings, then the workspace's files. Dictation is Android's own
  speech recognizer, one utterance into the box: not the web's hands-free talk. Send later books the message at once
  with its time, or to go after another agent's work lands. Every choice rides `Send` as one `SendOptions`; the core
  keeps the draft per conversation and uploads each staged file as soon as it is picked. The rungs light the tier the
  next message runs at: the one picked, else the one the last turn ran at, and for a conversation's first message the
  web's starting tier (Extra high) clamped to the model's ladder, which that message then carries, as the web's does
  (`Picks.effortInForce`).
- **New agent is a sheet over the board** (`newagent/NewAgentSheet.kt`). The New agent button slides it up with the
  keyboard open and the caret in the box. Its head says where the agent goes: the sandbox's logo and name, whose press
  lists the sandboxes and the computers it can run on. Under it are the files staged for it (thumbnail, name, the app
  it was shared from, size, and the × at the row's end; several sit side by side and scroll), the box, the first
  message's pills (Shared or Private, how it lands) and the
  conversation's toolbar. It is `Composer` in its `SHEET` form, not a second composer. Send folds the sheet into the
  card the core puts at the top of Active at once (`startedHere`), and the board scrolls to that card, whose press
  opens the conversation. The core keeps the draft per sandbox, so closing the sheet (Back, the scrim) loses nothing.
  The keyboard moves the sheet frame by frame (`WindowInsetsAnimationCompat`); the board under it neither shrinks nor
  lays out again. The shell's first idle piece after the board's first frame builds the sheet and its composer. The
  conversation screen opens only for an agent that exists: the Chats sheet's New, `/clear` and Fork open the sheet.
- **Shares and launcher shortcuts open the sheet** (`newagent/NewAgent.kt`). `MainActivity` takes `ACTION_SEND` and
  `ACTION_SEND_MULTIPLE` of anything. Text goes into the box (a lone link under the title the sender gave it), files are
  staged and upload at once, and with several sandboxes the sheet's head picks one. Signed out, the share waits
  through sign-in, kept if the activity is made again. A long press on the launcher icon offers New agent and Dictate
  to a new agent (`app/shortcuts.xml`, written per build variant with its application id), then the last three
  conversations opened (`newagent/Shortcuts.kt`, pushed as each opens), each a link the app opens natively.
  A share from cold has the sheet in the app's first frame. On the API 31 emulator with a software GPU that frame came
  1741 ms after the process started, against 1661 ms for the board alone (medians of 5), so the sheet cost about 80 ms
  there. Both went through the board preview's fixture, since the emulator has no account.
- **The board reads as the web's phone board.** A card draws what the web's compact card draws, from verdicts the core
  ported (`BoardCard`): its progress ring, its title, a live elapsed clock while a turn runs or its age otherwise, its
  standing in the web catalog's words, the line its last turn failed on, the step it is on, Land now on work ready to
  land, its reactions, and the agents it started in a tray under it. Each clock moves the moment it changes, not once a
  minute from when the board opened. A long press is the card's menu (`board/CardMenu.kt`, after the web's
  `cardMenu.ts`), and a swipe left archives it (restores it, in the archive) with an Undo along the foot. Its top bar
  (`board/BoardHeader.kt`) is the open sandbox's logo and name, which open the sandbox sheet, then search, the
  moon and the account's avatar. Search turns the bar into the filter: title, id or what was said in the chats (the
  daemon's search), with match case and the match count, and Everyone / Mine under it on a shared sandbox. A lane's
  heading is its name alone, as the web's; TalkBack hears its count with it. The Finished lane carries Clear and the
  archive's door. While another sandbox has something waiting for the reader, a line heads the Attention lane
  ("2 waiting in website · Show") as the next line under its name, from the core's watch of the other sandboxes, which
  runs only while the board is on screen; Show opens the sandbox sheet. That sheet (`board/SandboxSheet.kt`) is a grid
  of tiles, four to a row, as the web's rail and a launcher draw them: the logo over its name on one line, what waits
  there in the logo's upper right, and its presence dot in the lower right (the web's `SandboxPresenceDot.vue`: green
  awake, pulsing while agents work, grey starting, red not answering, none asleep). The open one stands raised, an
  unfinished setup is faded with its name in the warning's ink, and Add heads it. Where a sandbox runs is More's to say.
  A list of addresses read as a wall of `sandbox-….sbx.intentic.dev`, and thirteen tiles fit one screen. A logo (`shell/SandboxLogo.kt`) stands on the mock's raised tile: an uploaded picture
  fills it, and one made with the web's Stylize logo is that glyph's silhouette in its colour, filling the tile as the
  web's does. A sandbox with neither shows its name's first letter.
  The core turns the platform's data URL into one of those (`SandboxRow.logo`, `mobile-core/src/client/logo.rs`).
  Android cannot decode SVG, and a styled logo is saved as one, so the app draws the glyph named in its
  `data-intentic-logo` marker from its own copy (`scripts/glyphs.mjs` reads the web's glyphs, `_editor/ui/src/icons/logoGlyphs.ts`,
  and keeps the line glyphs the picker offered before 2026-12-16 for logos saved with one).
  An SVG uploaded before the web's cropper keeps the letter. (2026-12-16) Before, every sandbox showed its letter.
  The avatar (`shell/Avatar.kt`, the web's `Avatar.vue`) is the account's picture, which the core reads from the
  platform's `user.image` and says with the session (`mobile-core/src/client/picture.rs`), or the user glyph while
  there is none. (2026-12-16) Before, the session carried only the address, and every avatar was the glyph. The
  avatar's sheet (`shell/AccountSheet.kt`) is the web's account panel: the address, the account's places (`shell/AccountPlaces.kt`: Settings, Recently deleted while a deleted sandbox can come back, the
  community), and Sign out.
- **The moon is the web board's "I'm leaving"** (`board/AwaySheet.kt`; `BoardAway.vue`). It shows to a maintainer once the
  core has read what the sandbox's agents do while the owner is away (`WhenAway`): bare at rest, filled in the accent with
  "leaving" beside it once pressed, until the sandbox sees the owner back at an editor. Its press opens the web panel's
  words as a sheet: the offer or that it is so, how long it holds, what it does with questions, then All settings, and
  I'm leaving or I'm still here, which are `Request::Leave`. The switch and the minutes agents otherwise wait are changed
  in All settings, the web's own page. (2026-12-22) Until then it was a night begun by hand, with a morning worked out
  here from the sandbox's hours and the phone's zone data.
- **A waiting card carries its fastest answer** (`board/CardAsk.kt`, `AskForm.kt`). Under its meta row: a question whose
  choices fit one row of the card as buttons (the recommended one the accent) and Other…, a plan's first three steps
  with Review plan and Approve, a permission's words and command with Deny and Allow once (Deny is the web's Skip: that
  one call refused, the turn left to go on, as the notification's Deny), or the ask's words with Answer. A step keeps
  its `code` runs (the core leaves their backticks in), set in the code face on the boring tier's wash as a question's
  label is (`Ui.coded`). The core marks a question `inline` by its characters; the board then measures the buttons
  against the card's width, once per board event rather than per bind. A press takes the ask off the card at once and
  holds the answer for 5 s under an Undo along the foot, as the archive's Undo does; it goes when the Undo does, or at
  once when the board is left. Answer on a hand-off, an offer or a page opens the conversation, whose deck answers it.
  Review plan, Other… and a question too wide for the card open the answer sheet (`board/AnswerSheet.kt`). It walks
  every waiting ask on the board in lane order, with the agent's ring and title, "1 of 4", ‹ ›, and a sideways swipe.
  Each ask is the conversation's own card body (`AskCardView`), with the question at 16 and the recommended choice
  picked; a plan shows whole. Open chat is at the foot. Once one is answered the next slides in, and after the last the
  sheet closes. Its window and first page are built after the board's first frame. The asks come from `PendingAsks`
  (`AskReads`), read ahead one at a time for the first waiting cards and for the sheet's neighbours. A question the card
  can answer needs no read at all.
- **One activity, a floating dock.** Signed in, `MainActivity` holds the shell (`shell/Shell.kt`): Agents, Workspace,
  Messages, Run and More in a capsule of frosted glass floating over the foot (`shell/Dock.kt`), the web phone's rail
  turned on its side, in the rail's default order (the reader's pins live in the page's own storage, which the app
  does not read). Each tile is its glyph over its name; the picked one is marked by nothing behind it: its glyph's
  shapes filled (`glyph_<name>_picked`, which `scripts/glyphs.mjs` draws from the web's outline), glyph and name in the
  link's colour, the name a weight heavier, faded in as the last tab fades out. A press is a round ripple about the
  glyph that leaves nothing behind. (2026-12-16) The picked tab first stood on the raised, hatched plate, which the
  owner sent back as clutter: the app's big ones mark a tab by its own icon. Names
  share one size, the largest at which each fits, down to 9.5 sp, past which a name gives up all but its first word
  ("Espacio de trabajo" is "Espacio"). Each tile carries the core's count for it (`Event.Counts`), Run a turning mark
  while something runs; a new count redraws its own tile and lays nothing out. The screens run to the window's foot:
  the board and More scroll under the glass and pad their ends by what the dock keeps, and a page stops above it.
  Under the glass a native screen shows blurred and a little more saturated (API 31+): the capsule replays the
  screen's display lists into a `RenderNode` with a `RenderEffect`, rather than copying pixels, and never a WebView's.
  Before API 31 the glass is the card's colour over the canvas. The dock slides away as the reader scrolls on through
  the board or More and comes back on any scroll back, at either end, on a tab's press, and never while TalkBack
  explores by touch; New agent and the board's receipts drop with it to just above the system's bars. A press on the
  picked Agents or More goes to its top. The shell fades its screens into the canvas from the dock's top to the
  window's foot, in place of the system's scrim over its buttons, which cut a hard band across the cards. Idle on the
  board's fixture the window drew 64 frames in 5 s, the Run mark's 12 a second and the clocks' tick: the glass draws
  nothing at rest. The blur replays the screen at a quarter of its size: at full size it cost a fling 4 ms a frame at
  the median on the emulator's software GPU, at a quarter nothing measurable. (2026-12-16) Before, the bar was an
  opaque slab across the foot, its tiles glyphs alone. Workspace, Messages and Run are the one
  WebView, kept in this activity: a tab's press swaps visibility and moves the page's route, with no activity started
  and no reload, the board's list alive under it. More (`shell/MoreView.kt`) is the web phone's Menu page, native:
  Needs you in the web's sentences (`BarCounts.needs`), the open sandbox's other places (Terminal, Devices with how
  many computers are live, Browsers, Capabilities, Sandbox settings), This phone's Notifications (below), and the
  Account: the avatar's sheet's own places, drawn from the same list, the community marked as leaving the app. A place,
  or a page a sheet opens, shows in the same WebView with the page's title over it, the dock still under it (its tab picked, a tile's press
  going there). Back steps back through
  a web page, then returns to Agents (from a place, to the tab it was opened over), and leaves the app from Agents; the
  leaving pane follows the predictive back gesture. The sheets, More and the WebView are built once the board's first
  frame has reached the screen, one at a time while the main thread is idle.
- **Everything else is the web, in one WebView.** Workspace, Messages, Run, Terminal, the sandbox hub, capabilities,
  devices, browsers, the account's settings and Recently deleted, Home with its Add sandbox dialog, and an agent's
  Changes are the web editor's own screens (`web/`). One WebView is made after the board's first frame and moved into
  each screen that shows it (`web/WebScreen.kt`): the shell's tabs and places, or `WebActivity` for what opens over a
  conversation (Changes, a page, a link). Only the first of them loads a page. While no screen shows it the WebView is
  paused (`WebView.onPause`, `WebHost.shown`): warmed and left running out of sight, the page asked the main thread for
  a frame every vsync, 300 in 5 s on an idle board where the board itself drew 5. A screen that sends it to another place
  covers it in the look's canvas until the page has routed there and drawn (`WebHost.coverFor`, at most 1.5 s): a
  hidden WebView keeps the last frame it drew, so pressing Capabilities after Browsers flashed Browsers. The page is
  told no system-bar insets (`WebHost.framed`): every screen showing it already pads for them, and the page padding
  for them again left an empty band the navigation bar's height along its foot. The page runs in `?embed=native` mode
  (`_editor/web`: `app/environments/nativeApp.ts`, and `router/nativeHandoff.ts` for `intenticEmbed`), told the app's
  look in its address. Under the System look it follows the light the WebView reports (`prefers-color-scheme`), which
  a WebView takes from its context's theme (`isLightTheme`), so it is made in the app's theme rather than the
  application context's default, light by night as by day; an older WebView is told by force dark, limited to the
  page's own dark styles. Its ground before the first paint is the canvas of the activity showing it. It hands back
  routes the app draws, and it talks to the app through a message listener that only its own origin can reach. The core
  lends the WebView its sessions: the platform cookie, and a daemon session per sandbox.
- **This phone, as a sandbox's tool** (`device/IntenticPhone.kt`). The app carries the phone's side of a sandbox, the
  `:device` library Intentic Device is built on ([`_devices/android/device`](../../_devices/android/device), included
  by `settings.gradle.kts`): pairing, the gate, the tools, the pause switch and tile, the "connected" notice, and
  Passwords' autofill. A person gives their agent this phone without installing a second app.
  - **Two flavors** (`distribution` in `app/build.gradle.kts`), as Intentic Device has. `play`, the default, is the one on
    Google Play: no accessibility service, so the agent reads the screen only through screen sharing the person approves
    and touches nothing, no phone rules and no updater. `direct`, downloaded from intentic.dev/phone, adds
    [`_devices/android/control`](../../_devices/android/control) as `:control`: touch and type, the phone's rules and being
    its device owner, and an updater reading `intentic.json` off the latest release. All that differs between them in this
    app's own code is `device/Distribution.kt`, once per flavor. `PlayDistributionTest` and the manifest keep what Play
    forbids out of `play`.
  - A managed phone keeps its session. `shell/SignOut.kt` refuses signing out while somebody manages the phone, natively and
    for the web's own button, and says who can release it; the app is where that person and their agent talk.
  - Pairing happens in the app. A phone card's Connect on the web, opened here, says "Connect this phone": the page
    reads `&phone=pair` off its address and drops "Get the app". Its link to `intentic.dev/phone/pair#…` comes back
    to `WebClient`, which opens the library's pairing screen instead of a Custom Tab. The app also answers
    `intentic-device://pair`, which the intentic.dev page hands a scanned code to. A watch's code is not this app's:
    Intentic Device on the phone sends it on to the watch. The `direct` flavor also declares the App Link
    `intentic.dev/phone/pair`, so a scanned code opens it.
  - More's This phone gains "Agent on this phone", saying where the phone stands (not connected, connecting,
    connected, asleep, paused), and the assistant-only shell's menu has the same row (`device/PhoneDoor.kt`). Paired, it
    opens the library's own screen. Not paired, it opens the web's `/phones/connect` on the open sandbox, which makes this
    phone's card and pairs it in one press.
  - The sandbox wakes it through this app's own Firebase Messaging. `NotifyService` hands a `kind: "wake"` message to
    the library, and the phone's facts report `PushSupport`'s token, which the web registers on the relay as the
    Device lane's. The editor's `notify` rows for the same token stay separate, since the relay keys a row by token
    and sandbox.
  - Nothing of it is built for a person who never pairs. `IntenticDevice.install` keeps the application and nothing
    else, and the More row reads two preferences. The app's manifest removes the startup initializers its
    dependencies would add (AppCompat's EmojiCompat, OkHttp's platform), so a cold start runs neither. It costs the
    release APK 0.49 MB (download size 0.44 MB, measured 2026-12-17): the phone's code, OkHttp, AppCompat and the parts
    of BouncyCastle Passwords uses. BouncyCastle's unused Picnic tables and X.509 messages (1.3 MB of resources R8
    cannot strip) are left out at packaging.
  - Release note: the merged manifest now declares foreground services of type `specialUse` and `mediaProjection`,
    notification access, an autofill service, a Quick Settings tile and a boot receiver. Play Console asks for each
    foreground service type's declaration (with its justification) before a release that targets Android 14 or later.
- **A notification answers where it shows** (`push/`). The relay's message carries no words. The core fetches them
  (`Notification`) and, at the same time, what the notification can answer: the asks its agent waits on
  (`PendingAsks`) when it waits, or the agent's card (`NotifyCard`) when it is news. It is posted once its words are
  here and drawn again with its buttons when that read comes, so the read never holds it back (`NotifyService.kt`).
  The buttons (`Offers.kt`):
  - a question of one or two short choices: the choices, then Reply;
  - a plan: Approve, Read plan;
  - a permission: Allow once, Deny, Open. Deny refuses that one call and the turn goes on, as the board's Skip;
  - work ready to land: Land now, Review, worded `+64 −12 · 7 files · <branch>`;
  - news about an agent: Open, Reply; anything else: Open.

  Reply's words answer a question as its Other, and go to the agent as a message on anything else (`NotifyMessage`).
- **A press is answered by a receiver, not a screen** (`AnswerReceiver.kt`, a `BroadcastReceiver` under `goAsync`).
  It waits for the core the app's start began, makes one request for the sandbox and agent the notification names
  (`Answering.kt`), and draws what became of it (`Shade.kt`): "Answered: Hosted page" for 2.5 s, then gone; an ask
  someone answered first, gone at once; a failure, why, with Open kept. The 2.5 s is the receiver's own timer, which
  takes the answered one away only if nothing newer was drawn under its tag. Android's timeout on a post
  (`setTimeoutAfter`) outlives a cancel on Android 12 to 14 and took a new ask from the same agent, drawn inside those
  2.5 s, with it. No activity starts and no View is inflated.
  Every pending intent is immutable but Reply's. A waiting notification also goes when the daemon withdraws it (its
  tag again, no longer waiting), when the asks read as it arrives no longer hold it, and when the open sandbox's live
  board says its agent no longer waits (`Settle.kt`). On the emulator (Android 12, x86_64, `bench` build) a press took
  3 to 26 ms from the receiver's start to the notification redrawn, a round trip through the core included, with the
  sandbox's answer stood in for. A press that started the app's process took 98 ms from the process's start, 61 ms of
  it in the receiver with the core's start and one real request (answered "signed out" there). `PreviewNotify` posts
  the approved mock's four notifications with the sandbox stood in for. A real FCM message was not tried.
- **What the assistant says is a message, on a channel of its own.** A home conversation's turn is pushed under the tag
  `turn-home-…` with the assistant's words as its body. It is drawn whole, expandable, with Open and Reply and never
  Land, on the high-importance channel "Your assistant", so its sound can be set apart. Each one rings, where a second
  drawing of any other notification does not. It is not drawn while that conversation is on screen, and opening the
  conversation takes it away (`InFront.kt`). A user's home conversation has the same id in every sandbox they are in, so
  these are told apart by tag and sandbox (`Notice.key`).
- **Grouped per sandbox, on three channels, asked for when it matters.** Each sandbox's notifications are one group
  under a summary. What waits on the person is on a high-importance channel and news on a default one, both named and
  described from the web's catalogs; the assistant's is the third. Android 13's leave to notify is asked the first time
  an agent of the person's waits while the app is in front, not at first launch (`NotifyPermission.kt`), and for a user
  who has their assistant only, once the two have spoken. More's This phone › Notifications says
  On, Off or Blocked; its press asks while Android still lets the app ask, else opens Android's settings for the app.
- **Preview builds.** Every build but `release` carries `src/preview` (`debug`, `bench`, and the Baseline Profile
  plugin's own builds). It holds the board filled from a fixture, the conversation over the spike's fixture (the core
  opens and streams it itself, `OpenFixture`), the core's specimen of every kind of row (`--ez specimen true`), a web
  screen against a local demo of the editor, and the app's own look. The board's fixture signs in with a picture and fills the dock's counts
  (Agents counted from its Attention lane as the core counts it, again after each answer), More's Needs you, live
  computers and Recently deleted, the moon (`--ez away true` lights it) and what waits in other sandboxes too.
  `--es web <demo>` points its web tabs at the demo, and `--es link live` drops the reconnecting banner it shows by
  default. Its Attention lane holds a waiting card of each kind. Their asks and answers come from the fixture
  (`FixtureAsks`), so the answer sheet walks them and an answered card moves on to Active.
  `bench` is the release build with its own id (`dev.intentic.app.bench`) and the debug key, since a debuggable
  build's frame times say nothing about the one people get. Its conversation preview takes the spike bench's extras
  and logs `SPIKE_READY` at the first frame with rows, which a timing run reads off `adb logcat`. The board's preview opens
  the New agent sheet with `--ez newagent true` (or `--ez dictate true`) and hands a share sent to it on to the app.
  There the sandbox's answers the sheet needs (models, runners, Seal, uploads, drafts, a new agent's Send) come from
  `Calls.preview`, so Send puts a card on the fixture's board; its model picker reads a fixed list.
- **A cold start waits for neither the Keystore nor the core.** Unwrapping the secret took 12–15 ms on a Galaxy S10, and
  49 ms on first launch, when the key is made. The core's library loaded and started in 5 ms. Both run on a thread of
  their own.
- **The faces share their GPU programs.** Each kind of drawing is a program the GPU compiles the first time it is
  drawn: a gradient of two stops or of three, opaque or translucent, the hatch's repeating one, a path, an arc, a tinted
  bitmap. The board's first frame compiled 18 (19 by night), where the board before the redesign compiled 2. It now
  compiles 8 (9 by night), with the same look. A drop, a plate's lip, a ring's ticks and the dock's drop are bitmaps
  baked once and drawn with one paint (`ui/Faces.kt`'s `Baked`), so they share one program. A plate whose fill only it
  would draw (a gradient of three colours, a translucent one, the hatch, mixed corners) is baked whole per size and
  drawn the same way. A fill that falls from a sheen to its plain colour is cut to the two-stop gradient a card uses.
  What is left is the flat round rect, a card's gradient, text, a circle, three kinds of rect (one is the turning
  mark's, while something runs), the bitmaps' program, and by night the room light's radial gradient, which only a 5 MB
  bitmap could replace. On the API 31 emulator (`bench` builds installed in turn, 8 cold starts per build and look) the
  board's first frame came 854 ms after `am start` by day and 904 ms by night, against 1138 and 1160 ms before
  (medians). From `MainActivity`'s start the times were 553 and 618 ms, against 838 and 882. The emulator pays the
  compiles on every start, because HWUI keeps no shader cache there: `ShaderCache::initShaderDiskCache` skips it when
  `ro.boot.qemu` is set
  ([ShaderCache.cpp](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/libs/hwui/pipeline/skia/ShaderCache.cpp),
  [Properties.cpp](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/libs/hwui/Properties.cpp)).
  A phone keeps the compiled programs in the app's code cache across starts. `ActivityThread` points
  `HardwareRenderer.setupDiskCache` there
  ([ActivityThread.java](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/core/java/android/app/ActivityThread.java)),
  and the cache writes itself there 4 s after a compile
  ([ShaderCache.h](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/libs/hwui/pipeline/skia/ShaderCache.h)).
  An update clears the code cache (`clearCodeCache` on a replacing install,
  [PackageManagerService.java](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/services/core/java/com/android/server/pm/PackageManagerService.java)),
  and the cache drops its programs when the GPU driver's version changes (`validateCache` against `GL_VERSION`,
  [RenderThread.cpp](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/android12-release/libs/hwui/renderthread/RenderThread.cpp)).
  So on a phone the cost falls mostly on the first start after an install or update. On a Galaxy S25 Ultra (Android
  17, `bench` builds compiled with their profile, 10 cold starts per build and look) the board's first frame came 110
  to 117 ms after the process started, by day and by night alike, against 100 ms for the board before the redesign
  (medians). A plate with one radius all round draws as round rects rather than paths.
- **At rest the board draws a frame a second, 13 while something runs.** The one a second is for the cards' clocks;
  the hidden WebView used to ask for one every vsync (it is paused now, above). While anything runs, the Apps tile's
  mark turns a twelfth of a turn 12 times a second, by its view's rotation, and only while the tile is on screen. On a
  Galaxy S25 Ultra the board drew 65 and 66 frames in 5 s at rest with a run going, against 305 with the mark as an
  animated vector turning smoothly on the RenderThread. Flinging the board on the emulator, P50/P90/P99 frame times
  were 21/25/38 and 21/24/36 ms over two runs with 12 and 7% janky frames, against 22/34/48 and 21/29/40 ms with 21 and
  19% before. A 2000-row conversation was within noise of before: 18/21/23 and 11/21/28 ms against 14/23/28 and
  18/21/24.
- **Colours, strings and glyphs come from the web, not by hand.** `scripts/theme.mjs` evaluates every semantic role in
  `_editor/ui`'s `semantic-colors.css` (oklch and `color-mix()`, as a browser would) into `values/` and `values-night/`
  `colors.xml`. Night is Sanctum: the dark scheme with `_editor/web`'s `skins/sanctum.css` applied over it, so the web's
  other dark skin, `silver`, draws as Sanctum's night here too. The faces' own colours (the button tiers' plates, inks
  and edges, the land pill, the reader's bubble, a waiting card, the raised plate and its hatch, the scrim, the night's
  room light, code's syntax inks) are read from the kit's `primeng.css`, Sanctum, the approved mock and the web's board
  and chat styles; `scripts/lib/faces.mjs` says where each comes from, and the few the web only computes are constants
  documented there.
  `scripts/strings.mjs` copies the catalog keys `strings.keys` lists into `strings.xml` in all five
  languages, and those `../mobile-core/words.keys` lists into the core's `catalog.rs` for the rows it words itself.
  `scripts/glyphs.mjs` draws the icons rows use, and `scripts/icons.mjs` the launcher's. The outputs are committed. CI
  fails when they are stale, and rerunning the script is the fix.
- **Placeholders are numbered in English's order.** `{name}` becomes `%1$s`, `%2$s`… in the order the names first
  appear in the English message, so a call passes the same arguments whichever order a translation uses. A plural's
  quantities come from the web's own plural rules, applied to one sample count per CLDR (Unicode's locale data)
  category, so Polish gets `one`/`few`/`many` exactly where the web picks its three forms.
- **The core's secret never touches disk unwrapped.** The 32 bytes that seal the core's sessions are wrapped by an
  Android Keystore key and kept in `noBackupFilesDir`. A backup restored onto another phone carries the store but not
  the secret, so it opens signed out instead of failing.
- **Signing.** A local release build signs with the debug key. `mobile-release.yml` injects the upload key with
  `-Pandroid.injected.signing.*` and stamps the version code with its run number plus one. Play's API cannot upload to
  an app that has never had a build, so the first run's upload step fails: its bundle (versionCode 2), kept with the run
  as `android-release-<version>`, goes up by hand in Play Console. After that, start a new run rather than re-running
  one, since a re-run repeats its version code and Play refuses it. Leave `android_status` on `draft` until the app is
  first published: Play refuses a completed release of an app that is itself still a draft, and each one is rolled out by
  hand in the console. Closed testing, which a personal account must pass, is the `alpha` track. The listing and Play's declarations are written out in
  [STORE-LISTING.md](STORE-LISTING.md). That is the `play` flavor. The `direct` one is built with every release
  (`.github/workflows/chat-android.yml`) as `intentic-<version>.apk` with `intentic.json` beside it, signed with
  [Intentic Device's key](../../_devices/android/README.md). Android takes no update under another key, so the two flavors
  never replace each other: a phone with the Play one uninstalls it first, or adds Intentic Device beside it.
- **Passkeys and App Links rest on the web's asset links.** `app.intentic.dev/.well-known/assetlinks.json` is rendered
  by the web container from `ANDROID_APP_FINGERPRINTS`; the repository keeps no template of it. Release note: that
  variable needs the SHA-256 of every certificate that signs a build people install. That means Play's app-signing keys,
  Intentic Device's release key for the `direct` flavor, and the upload key for builds sideloaded from CI. Play has three
  for this app, each with a fingerprint of its own on the console's App signing page: a classical key that Android 16
  and older check, and a second classical key with a post-quantum one (ML-DSA-65) that Android 17 checks, where the
  post-quantum one is the app's identity. How Credential Manager and the app's own reading of its certificate behave on
  Android 17 has not been tried. Google sign-in
  asks the same of its project: an Android OAuth client for `dev.intentic.app` per signing certificate. The app hands the core its passkey origin,
  `android:apk-key-hash:` and the base64url SHA-256 of its own signing certificate (`auth/PasskeyOrigin.kt`). A sandbox
  that asks for a passkey shows "Use passkey" (or "Add a passkey") over the board. Tapping it runs the ceremony through
  Credential Manager with the options the core fetched (`auth/Passkeys.kt`), and the core reconnects once it went
  through. A link to `https://app.intentic.dev/agents/<id>` opens that conversation natively, and so does the web app's
  own form of it, `/s/<sandbox>/agents/<id>` (or `/home/<sandbox>/…`), on the sandbox it names: by its name and the tail
  of its id (`intentic-zi4n3i`), read back to the id against the account's sandboxes (`web/SandboxSegment.kt`), or by
  its whole id. A link to one of its pages, or to its changes, opens the WebView over it.
- **Every row is one stop for TalkBack.** A conversation row reads its text, and a board card its title, standing,
  clock, failure, step, checklist and what it asks; its answer's presses (the recommended choice said so), Land now,
  reactions and tray rows are stops of their own, and its long press is named Menu. A waiting card's Answer follows its
  text. Touch targets are at least 48 dp, and lane titles are headings.
  `src/androidTest` runs Accessibility Scanner's checks (espresso-accessibility) over sign-in, the board and a
  conversation. TalkBack itself was not run: turning it on is a system setting.
- **A Baseline Profile ships in every build.** `baselineprofile/` records it on a Gradle-managed Android 14 emulator
  (recording needs Android 13 or root), or with `-Pintentic.profileDevice=connected` on one adb already sees: the
  profile was last recorded that way, on the API 31 emulator after `adb root`. It covers a cold start to sign-in; the
  shell over the board, with its bar and the sheets it builds once idle, a card's conversation opened from it and the
  New agent sheet; and the conversation over the spike's fixture opened, scrolled and streaming. That recording took the
  profile from 3,861 rules to 10,379, and the compiled profile in the APK from 3.3 to 6.0 KB. The profile is committed
  under `app/src/main/baselineProfiles`, and `profileinstaller` installs it where the store has not. `benchmark/` times
  the `bench` build on a phone with Macrobenchmark, each test with only the JIT and with the profile. On a Galaxy S10
  (Android 12), with the profile as it was before that recording, the two were within noise of each other. A cold start
  to the first frame with rows took 271 ms without the profile and 272 ms with it (median of 10). Frame CPU time at P50
  was 5.9 and 5.8 ms flinging through rows, and 12.8 and 12.6 ms while rows streamed in. On a Galaxy S25 Ultra (Android
  17) with the profile as recorded now, the cold start was within noise too: the conversation's first frame came at 158
  and 159 ms, and its first frame with rows at 179 ms either way (medians of 10). The app's own code is a small part
  of either: the framework is compiled ahead of time already, and the core is native.
- **Bundled type.** Public Sans and JetBrains Mono ship as one variable TTF each, under the SIL Open Font License
  (`app/src/main/assets/licenses`). They add about 200 KB to the APK compressed. Every text is one of `Ui.Type`'s
  styles, the web's sizes at phone width, where its rem is 17.6 px and a CSS px is a dp: 13.2 for a card's title and
  the transcript's body, 12.1 for meta and labels, 15.4 for headers, 17.6 for a screen's title, 16.5 for the composer.
  Night writes every weight one step lighter (300, 400 and 500 for 400, 500 and 600), as the kit's dark mode does,
  picked from the variable font's weight axis. The icons are the lotus the site, the desktop app and the
  extension draw (`_site/site/scripts/lotus.mjs`): `scripts/icons.mjs` writes the launcher's foreground as a vector of
  its five petals in the ember, on the dark ground the iOS build uses, and `store-icon-512.png`, the Play listing's.

## Key files

- [app/src/main/kotlin/dev/intentic/app/core/Core.kt](app/src/main/kotlin/dev/intentic/app/core/Core.kt) — the JNI
  binding and the typed `send` and `observe` on top of it.
- [app/src/main/kotlin/dev/intentic/app/state/AppState.kt](app/src/main/kotlin/dev/intentic/app/state/AppState.kt) —
  the core's state as the screens read it.
- [app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt](app/src/main/kotlin/dev/intentic/app/ui/MainActivity.kt) —
  sign-in or a shell, where the browser's sign-in comes back, and where shares and shortcuts arrive.
  [shell/Shell.kt](app/src/main/kotlin/dev/intentic/app/shell/Shell.kt) is the whole one: the dock's tabs, the web
  tabs and places in the one WebView, and Back.
  [shell/AssistantShell.kt](app/src/main/kotlin/dev/intentic/app/shell/AssistantShell.kt) is the assistant-only one.
- [app/src/main/kotlin/dev/intentic/app/ui/Ui.kt](app/src/main/kotlin/dev/intentic/app/ui/Ui.kt) — the Views-in-code
  builder: type styles, button tiers and faces. [ui/Faces.kt](app/src/main/kotlin/dev/intentic/app/ui/Faces.kt) draws
  them: the plate, its drop baked once per shape, and the night's room light.
- [app/build.gradle.kts](app/build.gradle.kts) — the app, its release signing, and the cargo-ndk task.
- [scripts/theme.mjs](scripts/theme.mjs), [scripts/strings.mjs](scripts/strings.mjs),
  [scripts/glyphs.mjs](scripts/glyphs.mjs) and [scripts/icons.mjs](scripts/icons.mjs) — the colour, string, glyph and
  launcher icon generators; [strings.keys](strings.keys) lists the messages the app shows.
- [baselineprofile/](baselineprofile/) and [benchmark/](benchmark/) — the Baseline Profile's recording and the
  Macrobenchmark tests.

## Commands

```sh
bash _editor/android-app/scripts/gradle.sh :app:testPlayDebugUnitTest :app:testDirectDebugUnitTest   # pinned Gradle, no wrapper
bash _editor/android-app/scripts/gradle.sh :app:assemblePlayRelease :app:assembleDirectRelease
node _editor/android-app/scripts/theme.mjs      # colors.xml from the web's CSS; --check fails when stale
node _editor/android-app/scripts/strings.mjs    # strings.xml (and the core's catalog.rs) from the web's catalogs; --check
node _editor/android-app/scripts/glyphs.mjs     # the rows' glyphs from the web's icon pack; --check fails when stale
node _editor/android-app/scripts/icons.mjs      # the launcher and Play icons from the lotus; --check (launcher only)
node --test '_editor/android-app/scripts/**/*.test.mjs'
bash _editor/mobile-core/scripts/messages.sh    # core/Messages.kt from the core's messages
adb shell am start -n dev.intentic.app/.PreviewBoard   # debug build, once the app has started: the board from a fixture; --es link passkey
adb shell am start -n dev.intentic.app/.PreviewAssistant   # assistant only; --ez empty|several|notify true, --es link lost, --es then full
bash _editor/android-app/scripts/gradle.sh :app:connectedDebugAndroidTest   # accessibility checks on a phone
bash _editor/android-app/scripts/gradle.sh :app:generateBaselineProfile     # records the profile on an emulator
ANDROID_SERIAL=emulator-5554 bash _editor/android-app/scripts/gradle.sh -Pintentic.profileDevice=connected \
  :app:generateBaselineProfile                                              # ...on one already running (adb root below 13)
ANDROID_SERIAL=<phone> bash _editor/android-app/scripts/gradle.sh :benchmark:connectedBenchAndroidTest \
  -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true             # start, scroll, stream timings
# Before Android 14 Macrobenchmark reinstalls the app per test; where an install stalls, compile it yourself and run
# each benchmark once as it stands (-m verify for no profile; profileinstaller's INSTALL_PROFILE broadcast, then
# -m speed-profile, for the profile):
adb shell am instrument -w -e compilation ignore -e targetAppId dev.intentic.app.bench \
  dev.intentic.app.benchmark/androidx.test.runner.AndroidJUnitRunner
bash _editor/android-app/scripts/gradle.sh :app:assembleBench   # the release build plus the previews
adb shell am start -S -W -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ei rows 2000 --ez stream true
adb shell am start -S -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ei rows 200 --ez asks true  # the deck
adb shell am start -S -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ei rows 200 --es state ready  # header ring, +64 −12, land
adb shell am start -S -W -n dev.intentic.app.bench/dev.intentic.app.PreviewConversation --ez specimen true   # every row kind
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewBoard --ez newagent true   # the New agent sheet; --ez dictate true
adb shell "am start -S -W -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT 'https://example.com/a' \
  -n dev.intentic.app.bench/dev.intentic.app.PreviewBoard"   # a share, from cold
adb shell am start -S -n dev.intentic.app.bench/dev.intentic.app.PreviewBoard --es picture shot.png   # a staged picture
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewLook --es theme dark   # or light, or system
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewNotify --es answer done   # or fail, gone; --es only q|plan|perm|copy
pnpm -C _site/demo dev --port 47148      # the editor's demo for the web screens; in another shell:
adb reverse tcp:47148 tcp:47148
adb shell am start -n dev.intentic.app.bench/dev.intentic.app.PreviewWeb --es web http://127.0.0.1:47148/demo --es path /workspace
```
