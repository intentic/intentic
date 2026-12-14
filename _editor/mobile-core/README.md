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
  start (`../android-native/bridge-bench`). A row read per bind cannot pay that; a JSON request per tap could, but one
  mechanism is less to keep than two.
- **Typed views of the wire, not generated ones.** `src/wire/` declares only the fields the app reads. Its tests check
  those types against the contract's JSON Schema in `_shared/sandbox-contract/contract.lock.json`. The contract's
  objects refuse unknown fields, so a renamed field or a new required one fails a test rather than a phone. Both
  generators tried (typify, quicktype) failed on the contract's unions, or flattened them into structs of optional
  fields.
- **Sign-in and the board, store first.** `src/session/` holds the platform's Better Auth session (the signed cookie
  itself: the platform runs no bearer plugin) and each daemon's own 30-day token. `src/client/` sends the kept
  session, sandboxes and board as the core starts, then refreshes them and follows the open sandbox's `/events`
  stream, reconnecting with backoff. `tests/flow.rs` runs the whole path against a fake platform and daemon.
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
  git's words, its progress ring, the child agents folded into a parent's tray, and what its long press may offer. The
  board's and the conversation's presses act on agents by id (`src/client/act.rs`: archive, restore, rename, land,
  react, auto-approve, stop the family, stop watching, search, the archive), on the daemon routes `src/wire/act.rs`
  declares, and patch the kept board with what the daemon answered.
- **A conversation is rows, not frames.** `src/conversation/` keeps an open conversation's rows: the newest page of
  its record, then its live run over `/agent/attach`, whose patches count rows from the run's first one. Each row is
  rendered once per change and read by the list through `Core.rowCount` and `Core.row`, as `Event::Rows` says what
  changed in a list adapter's terms. The board's roster says when an agent starts a new run, which is when an open
  conversation attaches again. A sent message shows at once and is kept in an outbox until the daemon takes it: it
  carries its own id, and the daemon answers a repeated id with what became of the first, so a resend after an outage
  never delivers twice.
- **A conversation's chrome is read, not kept.** `src/client/chrome.rs` answers the screen around the rows from what
  the core already holds: the session's facts (status, how it lands, notifications, a held turn, a wall the turn keeps
  hitting, jobs left running) from the board's roster, the cards waiting on a person from the open rows, and what a
  long press on a row may do (edit, fork, rewind) from the rows around it. Its changes are the daemon's session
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
- **Its words are the web's.** `words.keys` lists the web catalog keys rows use, and
  `node _editor/android-app/scripts/strings.mjs` writes them, in all five languages with the web's plural rules, to
  [src/render/catalog.rs](src/render/catalog.rs); `Request::RowSettings` names the language. A notice's code is
  translated here, as the web translates it. `fixtures/specimen.json` holds one of every kind of row; its rendering
  is `fixtures/specimen.golden` (`GOLDEN=write cargo test specimen` rewrites it), and the app's preview opens it.
- **The store is SQLite,** in the app's data directory (`src/store/`). Migrations are append-only, numbered by SQLite's
  `user_version`.
- **Highlighting runs on Oniguruma.** It compiles a grammar's regexes about 15 times faster than the pure-Rust engine,
  which a Galaxy S10's cold start waited about 110ms for (`../android-native/README.md`, Results).
- **Measured before it was written.** `../android-native` is the spike that chose this stack. Its own core there is
  frozen as the decision record; this crate is the one that grows.

## Key files

- [src/bridge/messages.rs](src/bridge/messages.rs) — every request and event that crosses the bridge.
- [src/bridge/jni.rs](src/bridge/jni.rs) — the JNI functions the app's `Core` binds, and the event thread.
- [src/render/mod.rs](src/render/mod.rs) — markdown and code to one string plus span quads.
- [src/conversation/row.rs](src/conversation/row.rs) — one transcript row to its text and spans; `steps.rs`,
  `checklist.rs`, `notices.rs` and `cards.rs` draw the parts of a row they name.
- [src/client/mod.rs](src/client/mod.rs) — what the app drives: session, sandboxes, the open sandbox's link.
- [src/conversation/mod.rs](src/conversation/mod.rs) — an open conversation's rows and how a run's patches change them.
- [src/client/chrome.rs](src/client/chrome.rs) — the header, session sheet, dock and message menu's reads and changes.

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
