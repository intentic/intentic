# intentic-mobile

The native mobile client's Rust core: everything the app does that is not drawing or the platform's own APIs, so the Kotlin above it (and a Swift app later) stays a thin layer of views.

- **A headless client.** The core keeps the sessions, reads the sandbox daemon's streams (`/events`, a conversation's
  `/agent/attach`), applies transcript patches, keeps the local store, and renders rows to text and style spans. The
  app sends requests and draws rows. It never parses the wire itself, so a streamed patch crosses into Kotlin as one
  "rows changed" notice.
- **One bridge, two speeds.** Requests and events cross as JSON through one JNI function and one callback
  (`src/bridge/`). Their Kotlin types are generated from `src/bridge/messages.rs` by typeshare (`scripts/messages.sh`),
  so a message is written once. Rows a list draws every frame cross by functions of their own, as a `String` and an
  `int[]` of `[start, end, kind, arg]` span quads in UTF-16 offsets, the units a Kotlin `String` counts in.
- 2026-10-20: hand-written JNI, not UniFFI. On a Galaxy S10 UniFFI's calling convention cost a 200-byte string call
  131µs against JNI's 1.1µs, mostly its per-call structs rather than JNA itself, which adds only 6 to 7ms to a cold
  start (measured by the spike below). A row read per bind cannot pay that; a JSON request per tap could, but one
  mechanism is less to keep than two.
- **Typed views of the wire, not generated ones.** `src/wire/` declares only the fields the app reads. Its tests check
  those types against the contract's JSON Schema in `_shared/sandbox-contract/contract.lock.json`. The contract's
  objects refuse unknown fields, so a renamed field or a new required one fails a test rather than a phone. Both
  generators tried (typify, quicktype) failed on the contract's unions, or flattened them into structs of optional
  fields.
- **Sign-in and the board, store first.** `src/session/` holds the platform's Better Auth session (the signed cookie
  itself: the platform runs no bearer plugin) and each daemon's own 30-day token. `src/client/` sends the kept
  session, sandboxes and board as the core starts, then refreshes them and follows the open sandbox's `/events`
  stream, on the daemon's presence roster as a web tab is, so the sandbox stays awake while the app is in sight on it.
  `tests/flow.rs` runs the whole path against a fake platform and daemon.
- **What a person may do in a sandbox is the sandbox's word** ([access.rs](src/client/access.rs),
  `tests/assistant.rs`). `SandboxRow.role` is the platform's tier, which cannot tell a guest who chats with a few agents
  from a user whose access is assistant only (`agents: "home"`). So the link reads `GET /members/self` beside the roster,
  as the web's `useTier` does, and for an assistant-only user `GET /agents/home` for their conversation's id and whether
  it was opened. `SandboxRow.access` carries the answer. It is kept per sandbox, so a cold start with no network opens
  the right shell. A guest's link does not go live before the first answer, and a daemon too old to have the route
  means full access. The daemon cuts a person's streams when their access changes, so the redial reads it again; a
  sandbox that then refuses them by name ends its link, and if the platform's list has dropped it too, the next sandbox
  opens. An assistant-only user's first message opens the conversation, on a copy of its own as the daemon asks of a
  guest, and until then following it answers with no rows rather than waiting. Following a conversation the app already
  has open says its rows again, for a screen that was made again.
- **The account's picture rides the session** ([picture.rs](src/client/picture.rs)). `SessionState::SignedIn` carries
  it as base64 bytes, from the platform's `user.image`: a data URL the web's cropper saved is decoded here, and a
  Google photo's address is fetched with no credential, as the web's `<img referrerpolicy="no-referrer">` does. It is
  read at each sign-in and each start (`/rpc/me`), kept with where it came from so a start shows it before the network
  answers, and an address seen before is not fetched again. An address that does not answer leaves the last picture.
- **A lost link comes back the way the web's does** ([link.rs](src/client/link.rs), `tests/link.rs`). It retries
  after 1, 2, 4, then 5 s, starts that ladder again once the link has been live, and reconnects at once after a stream
  that ran 10 s. It also asks the platform to wake the sandbox, whether hosted or asleep on one of the owner's
  computers, where that computer's `ic` collects the ask. It asks again each minute while the sandbox stays away. Once
  the platform takes a wake, the link says `Waking` and asks the sandbox's `/health` every second for up to three
  minutes, dialling it whole once that answers, so nothing is minted for a sandbox still asleep. (2026-12-16) Only a
  hosted sandbox used to be woken, and the wait doubled to 30 s and never came down, so on a phone every sandbox read
  "Reconnecting… retrying in 30s".
- **A daemon session is minted from Google's proof first, as on the web.** A sandbox whose owner bound it with Google
  opens for that person's Google ID token and refuses the platform's identity assertion (`email-sign-in-off`) unless
  the owner let them in by email. So the token a Google sign-in used is kept, sealed, for its hour, and spent first;
  the assertion comes after it ([google.rs](src/client/google.rs)). Once the hour is up, a sandbox that needs a new
  session and meets that refusal sends `Event::GoogleTokenWanted`. The app answers with a token from Credential Manager,
  or with nothing, and every sandbox waiting at that moment shares the one answer. A token that comes after they
  stopped waiting (Google's chooser waits on the person) opens the sandbox again.
  2026-12-14: before this the core minted only from the assertion, so after a Google sign-in on a phone every sandbox
  its owner had bound with Google refused to open. `tests/google.rs` holds the order against two fake daemons.
- **Only the platform's clear word forgets anything.** Signing out forgets everything the store keeps, so the core
  signs out only when `/rpc/me` answers 200 with a body of JSON `null`, or a platform call answers 401 with the api's
  own JSON error (one naming its `code`). Better Auth and the api answer 500 when their database fails, so that pair
  is the platform's word. A 5xx, a timeout, an empty or HTML 200, a proxy's 401 page or a body that does not read is an
  error, and what was kept stays on screen. A daemon's token is forgotten only on a 401 carrying the daemon's own
  error, since minting another needs the platform. A refreshed sandbox list replaces the kept one only when it comes
  from the database the kept list came from (`GET /api/identity`, kept beside the list). A list from another database,
  or from one that cannot say which it is, is a reset: the kept rows it lacks stay after the rows it lists, as the web
  client keeps them ([listed.rs](src/client/listed.rs)). 2026-11-09: before this, any 401 signed out and any list
  replaced the kept one, so a platform answering off a restored or wrong database emptied the phone. `tests/outage.rs`
  holds both rules against a fake platform.
- **The board's cards say the web's verdicts.** `src/client/board.rs` ports what the web's phone card decides from an
  agent: its standing (`attentionReason`, then Scheduled, then New or Updated), its failure's kind, a broken land in
  git's words, its progress ring, and what its long press may offer. Which lane a card stands in and whose tray it rides
  in is the daemon's word (`AgentSummary.board`), put together in [lanes.rs](src/wire/lanes.rs). The board's and the
  conversation's presses act on agents by id (`src/client/act.rs`: archive, restore, rename, land, react, auto-approve,
  stop the family, stop watching, search, the archive), on the daemon routes `src/wire/act.rs` declares, and patch the
  kept board with what the daemon answered.
- **A conversation is rows, not frames.** `src/conversation/` keeps an open conversation's rows: the newest page of
  its record, then its live run over `/agent/attach`, whose patches count rows from the run's first one. Each row is
  rendered once per change and read by the list through `Core.rowCount` and `Core.row`, as `Event::Rows` says what
  changed in a list adapter's terms. The board's roster says when an agent starts a new run, which is when an open
  conversation attaches again. A sent message shows at once, below the live run's rows until the daemon's copy takes
  its place (the run's new rows go in ahead of it, so the run's patches keep reaching its own rows), and is kept in an
  outbox until the daemon takes it: it carries its own id, and the daemon answers a repeated id with what became of
  the first, so a resend after an outage never delivers twice.
- **A conversation's chrome is read, not kept.** `src/client/chrome.rs` answers the screen around the rows from what
  the core already holds: the session's facts (status, how it lands, notifications, a held turn, a wall the turn keeps
  hitting, jobs left running) from the board's roster, the cards waiting on a person from the open rows, and what a
  long press on a row may do (edit, fork, rewind, report) from the rows around it. Its changes are the daemon's session
  routes (`src/wire/session_acts.rs`), and one that answers with the conversation's card puts that card on the board at
  once.
- **A message carries the composer's choices.** `Request::Send` takes `SendOptions` (model, effort, account, acts-as,
  agent mode, mentions, and for a first message where it runs, starts and lands and whether it is private, or a time to
  send at), which `client/act.rs` maps onto the daemon's `POST /agent`. Auto asks `/agent/route-chat` first, for at most
  seven seconds, and sends on what it picked. A staged file goes to the workspace on `Request::Upload`, in 8 MB parts,
  before Send; drafts are kept per sandbox and conversation in the store (`client/composer.rs`). The pickers' lists
  are core reads too (`client/pickers.rs`): models with their accounts, runners, roles, branches, files, commands.
- **A row is drawn as the web's phone transcript draws it** (`src/conversation/row.rs` and the modules beside it):
  the prompt's bubble, a run's steps folded behind one line, tool calls with their summaries, outputs and diffs, the
  checklist, a turn's receipt, reports, news, notices and settled cards. A row still crosses as one string and its
  span quads; what it reads from the rows around it (its turn, the receipt its notices fold into, the reports a
  group draws) is worked out under the conversation's lock when it is drawn ([layout.rs](src/conversation/layout.rs)),
  and a row that arrives redraws the rows of its turn that read it. A press span marks what a tap does: a part opened
  or folded (`Request::Fold`, kept per row as the row streams on), a link, file or conversation (`Core.rowTarget`),
  or "Always show steps" (`Request::RowSettings`). Glyphs are the web's icon pack by number (`row.rs`'s `glyphs!`).
  `Core.turnStart` names the prompt a row's turn began with, which the screen pins over the turn being read. A prompt
  another sandbox sent is read as that sandbox's words as its row comes in ([sandbox_words.rs](src/wire/sandbox_words.rs)):
  it opens a turn as a prompt does, is drawn as a report is, and is never pinned.
- **Its words are the web's.** `words.keys` lists the web catalog keys rows use, and
  `node _editor/android-app/scripts/strings.mjs` writes them, in all five languages with the web's plural rules, to
  [src/render/catalog.rs](src/render/catalog.rs); `Request::RowSettings` names the language. A notice's code is
  translated here, as the web translates it. `fixtures/specimen.json` holds one of every kind of row; its rendering
  is `fixtures/specimen.golden` (`GOLDEN=write cargo test specimen` rewrites it), and the app's preview opens it.
- **A waiting card carries its ask** (`BoardCard.ask`, a `BoardAsk`; [asks.rs](src/client/asks.rs)). A permission's
  ask comes with the roster (`permissionAsk`). A plan or a question is a card in the agent's running turn, which the
  record does not hold until the turn ends, so the core reads the head of that run (`POST /agent/attach`, its first
  frame, then it closes), at most two at a time. It reads again only when the roster moves that agent's plan or
  question flag or its run, never on a timer. What it read is kept in the store beside the board, so a cold start draws
  it. A single-select question of up to three short choices (24 characters each, 48 together) is marked `inline`, for
  the card to answer where it is drawn. A choice's "(Recommended)" becomes `CardOption.recommended`, and its label
  without the mark is `shown`. A plan shows its first three steps as plain lines.
- **Asks, answers and lands reach any sandbox.** `Request::PendingAsks` answers with `Outcome::Asks`. The rows come
  from the open conversation when the agent's is open, and from its daemon otherwise. `Answer` and `Land` take an
  optional `sandbox`. A sandbox that is not open is reached with its kept session, or one minted for it, so a core a
  notification started in the background can answer too. An answered ask leaves its board card at once. It stays
  hidden until the roster and the asks read stop naming it, and comes back if the daemon refuses the answer.
- **A payment's yes carries the owner's approval** ([wallet.rs](src/client/wallet.rs), `tests/wallet.rs`). Above the
  wallet's "pay without asking" ceiling, or for a host off its allow list, the platform signs a payment only against
  an approval the owner made there. So a yes on a card that names the paid host first reads the wallet
  (`wallet.status`, kept for 30 s), then asks the platform to approve exactly that payment (`wallet.approve`, with
  the platform's sandbox id and the card's request id), and the reply carries the approval's id. If the platform
  refuses or does not answer, nothing is sent and the card keeps waiting. A wallet that asks for a passkey takes one
  pinned on the web, and the phone's passkeys are not those. There the phone sends nothing and answers `Failed` with
  code `WALLET_APPROVE_ON_WEB`, unless the signer would make that payment without asking. A card that names no host
  comes from an older daemon, and its yes goes as it did before; so does a Skip. The card's terms come from the rows
  the core read it in: an open conversation, or the head of the run the answer sheet read. A receipt says "Paid" only
  when the endpoint confirmed the payment. When the outcome is unknown (`uncertain`), the card says nothing either way.
- **A first message's conversation is on the board at once.** A `Send` with no agent puts a card for it at the top
  of Active (`BoardCard.startedHere`), titled from its first words the way the web titles one
  ([title.rs](src/client/title.rs)). The card goes when the roster lists the agent, or when the send is refused.
  `BoardCard.diffFiles`, `diffInsertions` and `diffDeletions` carry what an agent has written.
- **The bottom bar's counts are one event** (`Event::Counts` with `BarCounts`; [counts.rs](src/client/counts.rs)).
  The counts are the web rail's tiles (`sectionTiles.ts`):
  - Agents: the board's Attention cards, plus automation wakes held for a maintainer's yes.
  - Workspace: `recordableTotal` from `GET /git/changes`.
  - Messages: unread threads, contact requests and contacts' tasks held for an Allow. It is absent for a guest, and
    on a daemon whose hello does not list the threads route.
  - Run: whether the sandbox's apps or a program on the owner's computers runs (maintainers and owners).
  - More: the web's "Needs you" rows beside those (disk, GPU paused, away computers, sync, backup, environment,
    extensions, access requests), each for the tier the web shows it to.

  Each count is read once the stream says hello, then again when an `/events` frame says what it stands on moved: a
  workspace path, a ref, a repository, a runtime domain. Frames that arrive within half a second share one round of
  reads. The event is said only when a number changes, and the counts are kept per sandbox for a cold start. The only
  timer is the Apps tile's computers, asked every 30 s as the web asks them. It lives with the link, so it stops when
  the app leaves sight, and while the app is out of sight no read goes at all.
  `BarCounts.needs` lists the rows behind More's count and the messages waiting, in the web's order and with what its
  sentences name (a computer, a repository, the disk's free bytes), for the app's More page to word them.
- **Recently deleted** (`Request::DeletedSandboxes`, answered `Outcome::Deleted`): how many sandboxes this account
  deleted can still come back, from `GET /rpc/sandbox/trash`, for the account's Recently deleted row.
- **Other sandboxes' waiting counts** (`Request::WatchSandboxes`, `Event::Waiting` with `SandboxWaiting`;
  [waiting.rs](src/client/waiting.rs)). While the app says the board or the sandbox sheet is on screen and the app is
  in sight, every other sandbox that has checked in is read with `GET /agents/attention/mine`, once and then every
  45 s, as the web's door to Home reads it. A read that fails keeps the last count and says `asleep`, and so does a
  hosted machine the platform lists asleep, which is not asked. A sandbox that will not open for this account is not
  asked again until the watch is turned on afresh.
  `tests/asks.rs` and `tests/counts.rs` hold these against a fake platform and daemons.
- **The board's moon and More's live computers ride the counts.** The settings read the GPU row needs carries the
  what agents do while the owner is away too (`BarCounts.when_away`, a `WhenAway`), and the computers read for the away
  rows say how many answer (`BarCounts.live`: `machinePresence` online, as `schemas/hosts.ts` reads it). Both are a
  maintainer's: the Devices page's floor, and who may change the settings. `Request::Leave` says
  the owner is leaving, or still there after all, as the web board's moon does: it reads `GET /settings`, sets or takes
  out `whenAway.leftAt`, writes that one setting back (`POST /settings/patch`), and says it at once. A sandbox from before
  2026-12-22 kept night hours instead, and its board has no moon. `tests/counts.rs` holds the write against a fake daemon.
- **What a notification reads and says** ([notify.rs](src/client/notify.rs)). `Request::NotifyCard` reads one agent's
  card fresh from its daemon (`GET /agents/{id}`), in any sandbox, for a notification to offer Land on work ready to
  land. `Request::NotifyMessage` says a Reply that answers no card to the agent as a message (`POST /agent`), and keeps
  nothing to send later, so a failure is said at once. An answer to an ask that someone answered first fails with the
  daemon's `NOT_FOUND`, which the app reads as "answered elsewhere". `tests/notify.rs` holds the three against a fake
  platform and daemon.
- **The store is SQLite,** in the app's data directory (`src/store/`). Migrations are append-only, numbered by SQLite's
  `user_version`.
- **Highlighting runs on Oniguruma.** It compiles a grammar's regexes about 15 times faster than the pure-Rust engine,
  which a Galaxy S10's cold start waited about 110ms for. A token is marked
  with its role (keyword, string, function, number or comment: `SPAN_SYNTAX`), not a colour, through a theme whose
  "colours" are those roles; the app colours each role per look, and gives code its grounds.
- **Measured before it was written.** A spike (2026-10-19, `_editor/android-native`, out of the tree since 2026-12-21
  and whole in git) drew a 2,000-row conversation five ways on a Galaxy S10, medians over five starts and three runs:

  | | web editor | Kotlin views over a Rust core (chosen) | Rust draws | Flutter | plain Kotlin |
  | --- | --- | --- | --- | --- | --- |
  | Cold start, rows on screen ms | 2,302 | 112 | 202 | 215 | 183 |
  | Fling: fps, late frames | 29.1, 22.4% | 59.5, 0.4% | 59.7, 0% | 59.6, 0.2% | 59.5, 0.4% |
  | Fling: CPU ms over 7.1 s | 9,168 | 2,016 | 1,986 | 4,371 | 4,695 |
  | Stream: CPU ms over 11.5 s | 22,178 | 6,021 | 4,176 | 7,693 | 8,550 |

  Drawing everything from Rust spends the least while streaming, and would still need text selection, IME and
  accessibility built from scratch. The `jni` crate's `get_string` adds 0.85 µs a call, so a hot function uses
  `get_string_unchecked`.

## Key files

- [src/bridge/messages.rs](src/bridge/messages.rs) — every request and event that crosses the bridge.
- [src/bridge/jni.rs](src/bridge/jni.rs) — the JNI functions the app's `Core` binds, and the event thread.
- [src/render/mod.rs](src/render/mod.rs) — markdown and code to one string plus span quads.
- [src/conversation/row.rs](src/conversation/row.rs) — one transcript row to its text and spans; `steps.rs`,
  `checklist.rs`, `notices.rs` and `cards.rs` draw the parts of a row they name.
- [src/client/mod.rs](src/client/mod.rs) — what the app drives: session, sandboxes, the open sandbox's link.
- [src/conversation/mod.rs](src/conversation/mod.rs) — an open conversation's rows and how a run's patches change them.
- [src/client/chrome.rs](src/client/chrome.rs) — the header, session sheet, dock and message menu's reads and changes.
- [src/client/asks.rs](src/client/asks.rs), [counts.rs](src/client/counts.rs),
  [waiting.rs](src/client/waiting.rs) — the board's asks and answers in any sandbox, the bar's counts, other
  sandboxes' waiting counts.

## Commands

```sh
cargo test --manifest-path _editor/mobile-core/Cargo.toml
bash _editor/mobile-core/scripts/messages.sh          # rewrite the app's Messages.kt; --check fails when it is stale
node _editor/mobile-core/scripts/api-schemas.mjs      # the platform's schemas the wire tests check against; --check
node _editor/mobile-core/fixtures/record-live.mjs     # record this sandbox's own daemon into fixtures/live/ (ignored)
```

`api-schemas.mjs` reads `@intentic/api-contract`'s built `dist`, so build that package first. Live recordings are
the owner's own conversations: they stay out of git, and `tests/wire/live.rs` decodes them only when present.

The app builds the core for Android with cargo-ndk from Gradle (`../android-app`).
