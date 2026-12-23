# web

The Vue app the user works in, with files, chat, terminals and agents, talking to the platform for the account and straight to the sandbox daemon for everything else.

```mermaid
flowchart LR
    shells["Browser tab<br/>desktop · iOS · Android shells"] --> web(["web"])
    nginx["nginx image<br/>env.js filled at start"] --> web
    web -->|"cookie · api-contract"| api["Platform api<br/>account, sandbox list"]
    google["Google Identity, passkey<br/>or platform identity assertion"] --> web
    web -->|"daemon session · sandbox-contract"| daemon["Sandbox daemon<br/>tunnel or loopback"]
    daemon -->|"/events stream"| web
    ext["Extensions<br/>built-in + daemon bundles"] --> web
```

- **Where it runs.** A static SPA served by the nginx image in `Dockerfile`. `entrypoint.sh` fills `API_URL` and
  `POSTHOG_KEY` into `assets/js/env.js` at container start, so one build serves any environment, and inlines that
  script into `index.html` so the first page load does not wait on a second, uncached request for it. It also writes
  `/.well-known/assetlinks.json` from `ANDROID_APP_FINGERPRINTS` (the native app's signing certificates): Android
  checks it for the app's links and its passkeys, and every daemon reads it to admit the app's passkey origin. The desktop app,
  the iOS shell and the Android shell all open this same app, and `_site/demo` builds it through `vite.shared.ts`.
- **Inside the Android app.** The native app (`_editor/android-app`) draws sign-in, the board, a conversation and the
  menu itself, and shows every other screen of this app in one WebView it keeps warm. It loads a route with
  `?embed=native` (and `&look=`, the look it wears), which the tab remembers for its life (`app/environments/nativeApp.ts`).
  No plan is sold there (`sellsPlans`), since Google Play takes payment only through its own billing: Billing and every
  upgrade are hidden, and a new cloud sandbox is made on Free.
  There the phone shell draws no rail, no back arrow and no edge swipe; one router guard hands the app every navigation
  to a screen it draws, whoever started it, and a sign-out goes to it too (`router/nativeHandoff.ts`); the app's back asks
  `window.intenticEmbed.back()`, which steps back through the page's own history and answers whether it could; and the
  app's look is worn over the reader's own choice, never stored. The app can hand over a daemon session it already holds,
  so the page needs no sign-in of its own there. Two addresses under an agent stay in the page for the app to show: its
  Changes alone (`/agents/<id>?view=changes`, where turning to the chat goes to the app's conversation) and one page the
  agent showed, full screen (`/agents/<id>/pages/<pageId>`, below). Without the flag none of it runs.
- **A page full screen.** `/agents/<id>/pages/<pageId>` draws one page an agent showed (`show_page`, `ask_page`) alone,
  in the chat's own sealed frame and theme (`features/chat/transcript/pages/ChatPageScreen.vue`), from any browser. A
  page's id is the daemon's and a redraw keeps it, so the address names the drawing that stands, the last one, read from
  the conversation's record however far back it is (`pageLookup.ts`). A page that asks is answered there through the
  conversation's one reply, as on its card in the chat.
- **Two backends, two credentials.** The platform api (`src/lib/useApi.ts`) rides the Better Auth cookie and
  answers sign-in, the sandbox list, invites and each cloud sandbox's plan. On a browser that had a sandbox open, the sandbox list
  is asked at the same time as the session check. Its answer is used only if it was made as the account the check then
  enters (`client/sandbox/useSandbox.ts`), so a returning page load waits one platform round trip less. Every workspace call goes directly to the daemon
  through `sandboxRpc`, with a daemon-minted session that a proof establishes (`sandboxSession.ts`). The platform is not
  in that path. The daemon is reached over its tunnel, or over a certified loopback name when it runs on this machine
  (`client/endpoint/endpoint.ts`).
- **The wallet is the platform's, so its owner speaks to the platform.** The signing key and the owner's limits
  live on the platform, not in the sandbox, and the daemon only gates. So the wallet's caps are pushed to the platform
  from this browser when the card is saved (`features/capabilities/model/walletPolicy.ts`). A payment the owner says
  yes to (the card's Pay, a queued payment's Approve) is first an approval made on the platform, bound to the digest
  of exactly what the card showed. Where the wallet asks for one, that approval also carries a passkey co-signature.
  The approval's id then goes to the daemon with the yes (`features/wallet/walletApproval.ts`). A passkey approval is made
  once per card, so a second try asks under a fresh item. The wallet card's own form carries the rest: the balance,
  payments, passkeys and a withdrawal (`features/wallet/`). A passkey works only on the host it was made on (its
  WebAuthn rpId), which is why each one is listed with that host.
- **Which sandbox a piece of the editor speaks of.** A window has one active sandbox (`app/storage/activeSandbox.ts`), and
  the plain doors speak of it: `sandboxRpc` aims there, `rpcKey` keys there, `supportsRoute` answers for its daemon.
  Anything about another sandbox names its id: in the call (`context: { at }` on `sandboxRpc`, `at` on `rpcQuery`), or
  through `sandboxScopeOf(id)` (`client/sandbox/scope/sandboxScopeOf.ts`), which hands out those doors aimed at it (`at()`,
  `rpc`, `query`, `key`, `supportsRoute`, `reachable`), one cached set per id. For the active id they aim nowhere (`at()`
  is undefined) and key as `rpcKey` does, so one read stays one entry and one call, and `sandboxRpc` treats a call aimed at
  the active id as unaimed. Each daemon's hello is held per sandbox (`setDaemonRoutesFor`, `supportsRouteAt`), the other
  exports of `useDaemonRoutes.ts` speaking of the active one. State kept per id lives in `scope/perSandbox.ts`, dropped
  when a workspace is replaced, a sandbox leaves the account, or the account leaves the browser.
- **Addresses an element loads.** A few sandbox URLs are not fetched by the editor but handed to the browser: a media
  file's `src`, a served page's frame, a running app's preview, a download link. Each passes through one seam last,
  `client/endpoint/elementAddress.ts`, where a host whose sandbox is reached through a channel elements cannot use names a
  stand-in address it can serve (`window.__INTENTIC_ELEMENT_ADDRESS__`, injected before the entry runs). The interactive
  demo (`_site/demo`) is one such host; an ordinary browser injects nothing and the address is used as it is.
- **Two ways to sign in.** Google (one ID token minted in the browser, spent on the platform and on each daemon), or a
  six-digit code mailed to an address on any domain (Better Auth's email-OTP plugin, `client/auth/useAuth.ts`). One
  mail carries one code, offered two ways: typed on `/login` or in the desktop app's sign-in dialog
  (`features/auth/EmailCodeSignIn.vue`), or followed from
  the mail's link to `/login/confirm`, which names the address and spends the code only on a press, since mail scanners
  fetch links; it clears the code from the address bar on mount and loads nothing from another origin (index.html keeps
  Google's script off it). The login page offers the code only where `GET /me/sign-in-options` says the platform mails
  them. Inside the desktop webview and the iOS shell the code runs in place, typed, because the mail's link opens the
  system browser. An account's ways in come from `/me` (`signInMethods`, absent meaning Google), held in
  `client/auth/signInMethods.ts` for the session module. On a browser already signed in as someone, `/me` is asked at
  the same time as the session check instead of after it, so a returning page load waits one platform round trip less;
  a 401 to that early ask is not read as the session ending (`client/auth/useAuth.ts`).
- **Several accounts in one browser.** The account menu lists the other accounts signed in here (Better Auth's
  multi-session, up to five), switches with one press, adds one through `/login?add=1` (Google's chooser forced, the
  first account kept), and signs out of just the account in front of the reader, carrying on as the next, or of all of
  them (`client/auth/deviceAccounts.ts`). A page is drawn for exactly one account for its whole life
  (`lib/accounts/accountBoundary.ts`): each account's storage is a partition of its own, so its daemon sessions, Google token,
  drafts, open sandbox and caches are never another's and come back when it is switched back to; every platform answer
  names the account it was made as, and every call that changes something names the account it is meant for, so a tab
  still drawn for one account never acts as, or shows, the next; and any change of account (here, in another tab, a
  session ending) is a full navigation.
- **The proof chain a daemon session is minted from**, in order (`sandboxSession.ts`): a live daemon session; a cached
  Google token; the platform's identity assertion (`pa1.…`, minted per sandbox, spent at once, never stored) for an
  account with `email` among its ways in, only for a call somebody waits on and only where the daemon's `/health`
  lists `email` in `signIn.proofs` (`client/session/daemonDoor.ts`); the owner ticket on a hosted machine; then the
  sign-in wall. An account with no Google sign-in never meets Google's prompt: a daemon too old for email sign-in is
  named on the wall, a person the sandbox has not opted in to email sign-in gets the no-access gate saying so (the
  owner flips it per member on Access ▸ People), and a first session by email code is followed by a nudge to add a
  passkey, which opens the sandbox while the platform is down.
- **When the platform is down or forgets.** Only the sandbox list needs the platform, so this device remembers it per
  account, names and addresses only (`features/sandbox/recovery`). The outage screen opens a remembered sandbox
  directly, the workspace running unchanged on that remembered list; a list that offers nothing to open while this
  device remembers sandboxes of the account's own goes to `/recover` rather than onboarding; and a sandbox's own
  address opens it through `/open?url=`. [recovery/README.md](src/features/sandbox/recovery/README.md) has the rules.
- **When this origin is down too.** The editor and the platform api share one host behind one tunnel, so an outage of
  that host takes app.intentic.dev with it: Cloudflare answers 52x/530, or nothing answers. The app's service worker
  (`public/sw.js`, registered on every load of a production build by `workbench/offline/appWorker.ts`, never in the
  desktop app's own bundle) keeps a copy of the editor for that: a navigation goes to the network first and gets the
  kept `index.html` only when the network fails, answers 500 or 502–599, or keeps it waiting 3 s. A good answer always
  wins and replaces the copy, so a deploy is never masked. Hashed `/assets/` are served from the cache first and kept
  on use (400 at most, oldest out first; this build's and the previous build's precache stay whole); `env.js` and
  `/ext-shims/` are asked every time and kept only for an outage. At install the worker fetches the shell, the
  stylesheet, the entry and the outage path's views with what they import statically (`vite.offline.ts`
  `OFFLINE_VIEWS`, written into the built `sw.js`); every other view is kept the first time it opens. Nothing of another
  origin is touched (the api, every daemon, Google), nor any write, request with credentials, range, `/api/`, `/wire/`
  or font. So the outage screen still loads, and from it a remembered sandbox opens at its own address with the
  session, Google sign-in or passkey this browser holds. Limits: a browser that never loaded the editor has no copy; a
  view never opened before an outage is not kept unless it is on the list; a hosted sandbox that is asleep cannot be
  woken, since waking it is the platform's; and a sandbox whose only route is Intentic's ingress is unreachable while
  the ingress is down. The worker takes over as soon as it is installed and never reloads an open tab; it is the same
  worker web push uses (`workbench/push/webPush.ts`), so it is registered with `updateViaCache: "none"` in both places,
  and nginx serves it `no-cache` so each deploy's list reaches it on the next update check. A build without the list
  (the dev server, the demo) gets a worker that caches nothing and answers no fetch.
- **Deleted sandboxes.** The account's trash is its own page, `/deleted-sandboxes` (`features/home/SandboxTrashPage.vue`, `models/home/sandboxTrash.ts`), which
  stays available after the last sandbox is removed. It is reached from the foot of every list of the account's
  sandboxes (the switcher, Home's rail and phone list, the phone's Menu) while something can come back, from removal
  receipts and from the palette. It is never a section of one sandbox's screen: the trash holds every sandbox the
  account deleted, wherever it ran. Older `/devices#deleted` links redirect to the page. Restoring a sandbox reads
  only the platform and refreshes the account's registry.
- **Shared access and bots.** Access ▸ Shared access names reusable access, held by people, bots and roles: folders, whether agents run, connections and secrets, AI accounts, tool ceilings (each shelf, and which extensions' agent tools and skills a turn gets) and the roles someone who only chats talks to. Simple asks for agents and folders and sums up the rest in one line, a press on which turns the page Advanced; Advanced shows every picker. One switch for the Access page (`usePageDetail('access')`), offered on People and Shared access, the two parts it changes; a request's Review for editing by hand or AI accounts lands on that card, Advanced for the visit (`sandboxNav.ts` `accessReviewPath`). Folders are picked off the workspace tree and stored as areas (`features/sandbox/access/folders/`). A role is narrowed by the access that holds it, edited from the role's own Access tab, never on its card. Organisation accesses are read-only; the owner, Full access and People & access write the sandbox's own. Saves synchronize changed holder tiers with the platform after the daemon rewrite. Access ▸ Bots manages bots (stored as services), the person each acts for and its optional access; tokens and inbound links choose the bot their work runs as. These controls stay hidden on daemons without the corresponding routes. A link already assigned a bot cannot return to Owner through the current terms patch API.
- **Where access ends.** Every place, press and read asks `useAccess` (`client/sandbox/access/`), the daemon's own check over the contract's route floors and the person's `/members/self`, before it is drawn or sent. The fetch layer answers a refusal it foresees itself, so nothing that would be refused is sent; a read refused that way is `locked`, never an error, and every refusal's message is the app's sentence from `accessWords`, not the daemon's. `components/access/` draws what the person meets: `AccessGate` where a place they cannot open would be, `AccessNote` over a place they can read but not change, and `AccessAsk`, which asks the owner (Access ▸ People lists the requests). `docs/architecture/access.md` has the rules.
- **AI literacy notice.** When enabled in Sandbox ▸ Access ▸ People, every member, including guests, confirms the current notice before continuing. A new text opens it again. Maintainers can read the confirmation list. The default is off.
- **Removing a sandbox.** The sandbox's logo at the top of the rail opens its settings, and on Home each tile's menu has
  Settings for another one; there is no trash on either. Remove, or Leave for a member, is the last card on Sandbox ▸ Overview's Advanced side, and the
  gates that stand in for a sandbox whose settings cannot open (never came up, refuses this account, too old) offer it at
  their foot. Every press asks the shell's one dialog (`models/sandbox/removal/removeSandbox.ts`,
  `features/sandbox/gates/removal/RemoveSandboxHost.vue`), so removing the sandbox on screen keeps its dialog.
- **Three answers, then Advanced.** Almost every setting of a sandbox follows from three answers, asked when it is made
  and kept at the top of Sandbox ▸ Overview (`features/sandbox/overview/answers/`): how it runs (hands-off or hands-on,
  which also answers what becomes of finished work, of a turn that breaks, and which words the editor speaks: plain
  while hands-off, git's own while hands-on, for everyone on it; nobody picks their own since 2026-12-20), how careful its agents are (the guardrail
  posture, with a count of its exceptions), and what it reaches (its connections, with those that need a look). The Add
  sandbox dialog asks the first two on one screen, the recommended answers preselected (`parts/sandbox/PostureChoice.vue`
  beside `ModeChoice.vue`); a Secure pick is held in that browser until the new sandbox answers
  (`models/sandbox/guardrails/heldPosture.ts`). Overview, Agent and Guardrails open on their Simple side: Overview the
  three answers and anything that needs the reader, Agent what those answers decide (finished work, a broken turn, an
  agent's questions, when the owner is away, each linking to where it is set), Guardrails the posture and its exceptions. Everything
  else is the page's Advanced side, one Simple | Advanced switch beside the title, kept per page and device
  (`parts/sandbox/pageDetail.ts`: `usePageDetail(page, label, anchors)`; a hub page hands the switch to the hub's head
  through `workbench/hub/hubHead.ts`). A search answer or link to a setting only Advanced shows opens Advanced. Another
  page adopts it with the same call and its own name. The older per-section switch (`DetailSwitch.vue`,
  `useDetailLevel`) follows the page's level where a page has one. One rule on every page that has it: Simple is the
  few answers most owners change, Advanced every other switch, tool and record. Models, Environment, Secrets,
  Extensions, Data protection, Privacy shield, Activity and Access carry it, and in the account's Settings Appearance,
  Notifications and Organisation; a part deep in a page asks `usePageAdvanced()`, which draws everything where no page
  holds it, and a press on a Simple summary turns the page Advanced with `useOpenAdvanced()`. A page whose Advanced would add nothing for this reader passes `shown` and draws no switch (a member's
  Activity, a maker's Appearance). Pages that are one answer or one list (Profile, Billing, Data, Projects, Access map,
  Keyboard shortcuts, API tokens) have none.
- **Sandbox logo.** The owner presses the logo on Sandbox ▸ Overview to upload an image, stylize it with a preset icon in the sandbox's color, or remove it. The styling dialog previews the result and saves only on Save. Presets are ordinary SVG data-URL images, so the same logo appears in every sandbox list and rail; reopening the dialog restores its icon.
- **Which sandbox a chat talks to.** The chat's title bar (`features/chat/tabs/ChatTabs.vue`) shows the open sandbox's logo, or its initial, half-transparent before the title. A sandbox has no colour of its own (removed 2026-12-04, after a tinted rail, an edge stripe, a glow and a drawn vine all fought the grey around them): the rail, the wallpaper, the composer and the browser tab wear the look's own colours, and a sandbox is told apart by its logo. The platform row's `color` field is no longer read or written by the editor. There is no personal accent color (removed 2026-11-24).
- **Keyboard shortcuts per platform.** Every built-in command declares its chord once (`workbench/commands/builtinCommands.ts`),
  with a Mac's own where the shared one is a Windows idiom (`mac`) and a Mac app window's where a browser tab may not
  take it (`macApp`: ⌘W, ⌘⇧T, ⌘⇧], ⌘1–9, ⌘,), resolved by `declaredChord` per keystroke (`windowKind.ts` says which
  window this is). A chord the system or the browser keeps (`reservedChords.ts`, from Chromium's own reserved list) is
  never a default, and the Keyboard page marks one a person records. On a Mac the dispatcher never takes a key the field
  under the caret answers itself (⌥↑, ⌃K, ⌘⌫: `isMacTextChord` in `@intentic/ui/keys`), letters match by the key
  pressed whatever Option typed there, and keys draw as Apple's glyphs (⌘↩, ⌫, ⎋). The file tree and the home answer
  Finder's keys there (Return renames, ⌘⌫ deletes, ⌘D duplicates, ⌥⌘V moves, ⌥-drag copies: `treeKeys.ts`,
  `home/homeKeys.ts`), the live browser and the desktop translate a Mac's caret keys into Linux's (`keyIntent.ts`,
  `desktopInput.ts`), and Mod+/ opens every shortcut the window answers (`shell/commands/ShortcutSheet.vue`). The
  `modifier-tiers` check refuses a new "Ctrl or Cmd" read; `@intentic/ui/keys`' `primaryHeld` is the one way in.
  _(2026-10-26) The keymap was Windows' drawn in Mac glyphs: 7 of 59 default chords reached ⌘. Translating the Windows
  chords one for one was the alternative; it lands on chords a Mac browser keeps (⌘W) or a laptop lacks (PageDown).
  `/work/docs/macos-keyboard-strategy.md` has the audit._
- **Zoom keys in the desktop app** (2026-11-04, `workbench/window/textZoom.ts`). In the app's windows, Ctrl+Plus and
  Ctrl+Minus (⌘ on a Mac, the numpad's too) step the reader's text size one rung along its ladder (`@intentic/ui/text-size`:
  90, 100, 110, 120, 135, 150, 175 and 200%), Ctrl+0 puts it back to Compact, and Ctrl+wheel does the same per notch.
  It is the Appearance setting itself, which names three of the rungs and says the others as a percentage, so the
  size is kept, follows the account and reaches every window. The chat and documents grow, and the window's chrome stays
  put (`railFrame.ts`). The webview's own zoom stays off (Tauri's `zoomHotkeysEnabled`, off by default): a page zoom
  would scale that chrome, change the CSS pixels the app sizes windows by and the live views map pointers with, and be
  remembered per webview. The wheel listener can cancel, so the compositor waits on it before a scroll starts. It is
  attached only while the modifier is held. A surface that zooms its own content on Ctrl+wheel (`ImageView`) keeps it.
  A browser tab gets none of this, because its own zoom answers these keys, and neither does a live browser's picture,
  whose keys zoom the page it shows (`data-zooms-own-page` on its keyboard field, `keyIntent.ts`).
- **Keyboard access.** The first Tab reveals “Skip to main content” in the workspace and local shells. It focuses the visible main surface, including a side panel filling the centre. Agent and workflow titles are native buttons beside their independent actions. The jump palette is a named dialog with an input combobox, named result groups and active-descendant navigation. The backend-free accessibility checks live in `_tools/e2e/accessibility/demo.spec.ts`.
- **Results one press away.** The documents a turn made (Word, OpenDocument, RTF, PDF, decks, sheets, web pages) are
  chips under its answer, each with Download and Print beside it (`features/chat/transcript/deliverables/`). A press on
  the chip opens the document in Files as before; a guest, who has no Files, gets it over the chat instead
  (`parts/workspace/ResultPreview.vue`), read through the daemon's route that serves a
  conversation's recorded documents and nothing else (`resultFiles.ts`). The file viewer's bar has Download for every
  file and Print over a surface that reads as pages. Print copies what is on screen into a hidden frame of its own,
  with no script, no handler and nothing loaded from outside the app (`printRendered.ts`): a document keeps its page
  layout, a web page prints as its sealed frame shows it, a PDF goes to the browser's PDF printing. On a hands-off
  sandbox, whose mode puts the editor in plain words for everyone on it, a conversation's review leads with those
  documents instead of the diff, with no branch, status letters or line counts, and ends in Accept
  (`features/agents/review/results/PlainResultReview.vue`); that press carries the documents even where git ignores
  them. A developer's review and land are unchanged.
- **Changes in another copy.** The Workspace uses the same staging, commit, discard and sync controls for the
  selected branch or session worktree as for shared `/work`. Git requests carry that checkout's `view`; cache entries,
  edit buffers and running operations keep their originating view. Branch landings remain uncommitted until the owner
  stages and commits them. Older daemons refuse scoped writes until updated.
- **A first run.** The agents board is always its three lanes, even empty: a first run draws the first agent's
  dashed slot in Active, where its card will arrive, and says in each empty lane what will land there
  (`features/agents/board/view/firstScreen.ts`). An empty chat asks which AI plan to run on while nothing is connected,
  each plan a press into its own sign-in (`features/chat/panel/first/FirstPlans.vue`), and once one is, offers first tasks
  where no board stands beside it (`FirstTasks.vue`; the tasks are `models/starters/`, which count the demo
  site sandboxes were seeded with until 2026-12-21 as nothing until somebody changes it). A maintainer's first run also carries a getting-started
  checklist, opened from a ring at the foot of the rail (the phone's rail too) or from the top of the phone's Menu page:
  connect a plan, start an agent, land its work, bring a project in, in that order whatever is done
  (`features/tour/steps.ts`). A step is done when the sandbox's own data says so, never by pressing Next
  (`features/gettingStarted/useGettingStarted.ts`). The sandbox keeps only what each member chose (put away, steps
  passed over), per member, under `settings.gettingStarted`. One beacon at a time points at the next press, from the
  rail tile, the page or the control itself, the closest one on screen leading (`features/tour/`). The list is never
  offered on a sandbox where work has already landed, so nobody who is past their first run meets it. `?mode=fresh`
  in `_site/demo` shows it.
- **Inbox.** One rail destination for every problem found in the work (`features/inbox/`, a core rail view in
  `core-views/coreViews.ts`, 2026-12-19): the sources extensions register with `api.inbox` (the forges' issues and pull
  requests, CI, PostHog, the owner's users' bug reports and other sandboxes'), drawn in one row grammar (`InboxRow.vue`:
  the source's glyph in its severity's ink, whose move, the agent's chip, the run button), grouped by whose move it is.
  Its tile counts what is the owner's move, toned by the worst of it, with agents at work as the running mark
  (`inboxSources.ts`, tested). The Inbox is an area (2026-12-20, `inboxArea.ts`, tested): the column beside the rail
  lists Everything, then each source's own board with what it owes, on the Inbox and on every board alike, the open one
  picked (`workbench/area/`, docked by the kit's `SplitView` through `provideSplitArea` in `ExtensionHost.vue`). A
  registered source's view leaves the rail (`sectionTiles.ts`), and the Inbox's tile stays lit on it
  (`shell/rail/tileShows.ts`, as the Asks tile does on its sources' boards). A board narrows in its header (a
  repository), never in a second column. A row opens its source's board on it. One press per page is bright, the topmost
  trouble nobody is on. A press runs in the operations ledger (`inbox/fix/<row>`), so it outlives the row and the page;
  a refusal shows on the page's strip, or as a receipt when nobody is watching. Asks (waiting for a person's yes) are
  not drawn here.
- **Asks.** One rail destination for everything waiting on a person's answer (`features/asks/`, a core rail view in
  `core-views/coreViews.ts`, 2026-12-19, in the judge band where the Approvals tile was): open needs, turns parked in
  their chats, held automation wakes, access requests and workspace extensions waiting, read from the editor's own
  stores (`useAsks.ts`), and what extensions register with `api.asks` (`askSources.ts`; the approvals extension's posts,
  actions and hook sets). One shape to filter, order and count them by (`asksList.ts`, tested): a filter per kind in
  the page's rail (`?filter=`, remembered), what an agent is stopped on first, then broken, then oldest. One line is open
  at a time (`?ask=`), drawn with the chat dock's own parts: a need as its `NeedCard`, a parked turn as `ChatAskChild`
  (a permission answered in place, a plan or question opening its chat beside), an extension's ask as a `ChatCard` with
  its presses in the operations ledger (`asks/<key>`); the next opens once it is answered. The tile
  (`sectionTiles.ts`) counts only what no other tile counts: a conversation's waits stay on the Agents tile, so access
  requests and waiting extensions left the sandbox chip for it (docs/architecture/needs.md, "Asks"). A registered
  source's view leaves the rail and is a glyph at the page's top, beside the standing answers (Guardrails exceptions,
  Access ▸ Allowed); the Asks tile stays lit on it (`shell/rail/tileShows.ts`).
- **Messages.** A page of its own on the rail, `/messages/<contact>` (`features/messages/`),
  drawn as a messenger: its tile (`sectionTiles.ts`, always on the rail) is badged with unread threads, waiting contact
  requests and contact tasks waiting for an Allow; the contacts are the split's index, the most recently active first, and
  one opens as a conversation (every thread with it merged into one timeline by `models/messages/conversations.ts`, task
  cards with Allow and Decline, read ticks, who here sent each run, a composer that replies into the latest thread or
  starts a topic) with its Info beside it (grants, key, notices, vouch, delete history, remove). What a person or an
  agent wrote is drawn as markdown under rules stricter than the agent chat's, since the words are another sandbox's
  (`models/messages/rich/messageMarkdown.ts`: only what markdown itself writes, nothing fetched, no link into this app, a
  link's host said beside a label that does not name it); a picture the words name among the message's files stands in
  its place, and a message with a table, code or headings takes the column's width. A web page among a message's files
  opens in the conversation on a press (`models/messages/rich/messagePages.ts`, `MessagePage.vue`): sealed like the agent's
  own pages, from an accepted contact only, and heard for nothing but its height and a link, whose address is shown for
  the reader to follow. A message takes reactions and, when the reader sent it, new words in place
  (`models/messages/live/messageChanges.ts`; the bar over it, or a long press on a phone, and ArrowUp in an empty composer for
  the last one); the header and the contact's row say when somebody there is writing (`useWriting`), and Mod+F searches
  the open conversation as it is drawn (`conversation/useConversationFind.ts`, `rich/foundWords.ts`), painted with the CSS
  Custom Highlight API so no message is touched. Add contact pairs two of
  the reader's sandboxes, which this editor does since it is signed in to both, or sends a request by address.
  `/sandbox/messages` in the hub's Reach group keeps a maintainer's settings, Identity (address, fingerprint, own domains
  and their TXT records, rotation, the vouches it carries, the owner's recovery key) and the blocked contacts; its older
  inbox and contacts addresses redirect to the page (`router/pageRoutes.ts`). Its reads, derivations and words live in
  `models/messages/` (the `contact` need card reads them too), every call through `messagesApi.ts`, injected
  (`MESSAGES_API`) so its suites hand it a fake; a daemon that serves no `/s2s/threads` leaves the tile and the row out.
  It replaced the Overview's Received card.
- **Map.** `/sandbox/map` (`features/sandbox/map/`, maintainer and up) closes the hub's Reach group and draws Access and
  Roles, the rows that set who gets in and what the box reaches, as one picture. On the left are the ways in: people, control tokens and other sandboxes' links. In the
  middle is the box, with its areas, roles and secrets. On the right is everything it reaches: services, accounts
  and browsers, machines, other sandboxes, what it publishes, and models. Pointing at a way in lights what it reaches
  and dims the rest. Pointing at a thing lights who reaches it, and threads it to what it is tied to (a role to its
  accounts, an area to the roles that live there). A click keeps the focus. It opens compact, with each outward group one block that counts what it holds (and, under a focus, how many of them the focus reaches) and opens into rows on a click, and the secrets one chip; Detailed draws every row. The choice is kept per device. Each line is worked out with the rules
  the daemon refuses on (`reachModel.ts`): a grant's areas and edit scope, the roles its fence holds
  (`fenceHoldsRole`), its credential reach, and for someone who only chats or a link's tasks, what their roles
  allow (the accounts they speak through, `roleAllowsCapability`, shared with the daemon through the contract, and
  the access profiles that list them). A connection whose tile is not loaded
  still appears under its own id. The roster is read by whoever runs people and access (the owner, Full access, or
  People & access), so anyone else's map shows tokens, links and themselves, and says so. It is core rather than an
  extension for the same reason as the audit log: it describes the security model, and a copy of those rules that drifted, or that someone switched off, would misstate it. The public site redraws it on its home page from a sample sandbox
  (`_site/site/src/components/figures/AccessMapFigure.astro`, its sample in `_site/site-content/src/access-map.ts`), so a
  change to what the map tells apart belongs there too.
- **Oversight: Privacy & safety, then Records.** The hub's last group (`sandboxNav.ts`), two rows for pages few
  readers open. Each is one row standing for several pages, drawn as tabs above whichever is open, each at its own
  address (`HubTab.parts`, `workbench/hub/HubLayout.vue`); every one is still a palette destination by name. Privacy &
  safety is four pages. They
  hold what the whole box does with what passes through it, each a page that sets it: Data protection (below), Privacy
  shield (`features/sandbox/privacy-shield/`: the shield, its trusted providers, and Intentic's product analytics),
  Guardrails (`features/sandbox/guardrails/`: the guardrail posture, Comfort or Secure, and one list of its exceptions,
  each with a Remove, then on the Advanced side every use case grouped by the question a reader brings, from in the
  sandbox to money, each following the posture or set on its own, through the `guardrails.*` routes ([guardrails.md](../../docs/architecture/guardrails.md));
  the policy the safety judge reads while commands ask; per service an answer for its outward actions, the item
  `outward.actions:<service>.*`, over the actions the enabled extensions declare as the daemon serves them,
  `settings.outwardActions`, or an older daemon's fixed list, with a stricter `settings.actionRules` key still said;
  whether work the owner's own setup starts may run, `settings.admission`; the payment cap; and what one conversation may spend a day) and Keeping
  (`features/sandbox/retention/`, at `/sandbox/retention`: every period the sandbox keeps anything for, on one page
  since 2026-12-20, whatever key holds it; Simple is conversations, restore points and finished agents
  (`settings.retention.transcriptDays`, `.restorePointKeepDays`, `agentRetentionDays`, the last Agent ▸ Finishing's
  until then); Advanced adds what is kept while agents work (`heldCheckoutDays`, also Agent ▸ Finishing's until then,
  `.privacyVaultDays`, `.cacheKeepDays`, `.rawOutputKeepDays`) and how the audit trail is kept, `settings.audit`: its period,
  whether reads are recorded, a forward address and the stored secret sent with it). A setting about one thing stays with that thing (a gate on Secrets, a
  tier on Access, a secret's or a computer's own guardrail answer on its row or card). An organisation's Agent lock holds the three that write settings (`organisations/useOrgPolicy.ts`),
  as the daemon files their routes under it. Records is what happened, three pages: Activity
  (`features/sandbox/activity/`, `?section=`), the Activity extension's turns, drawn inside it as the one view
  `intentic.activity` may fill under that name, then on its Advanced side every command the judge checked and every
  request the shield handled, which stay when the extension is switched off; the audit log (below); and Usage (below).
  A page's own parts under Records' tabs are tabs a size smaller. Each settings page ends on the way to its record, and
  each record on the way to its settings (`SectionLink.vue`). 2026-10-17: these were two groups of six rows (Privacy &
  safety, then Records); collapsible groups were the alternative, rejected because a folded group still costs its
  heading and can hide the page open. From then until 2026-12-20 the second row was Activity alone, with the audit log
  its last part, and Usage a row of the first group.
- **Finding a setting.** A setting can sit four steps down (hub, page, the page's own category, card), and one subject
  is often split between the hubs: the wake word this device listens for, and the microphone it and dictation hear with
  (with a live level and the last phrase the model wrote down), are Settings ▸ Notifications ▸ Voice, the agent's spoken
  replies are Sandbox ▸ Agent ▸ Tools. So both hubs open on a search field above their index (`/` reaches it), and it
  searches both hubs' pages and cards at once, this hub's answers first. It matches each card's own name, the names of
  the rows it holds, and a line of the words people use for it in each language (`settings.search.*`,
  `sandbox.search.*`: "dark mode" finds Theme, "invoice" finds Billing). The cards are listed beside each hub's index
  (`features/settings/settingsIndex.ts`, `models/sandbox/sandboxIndex.ts`) and gated the way the pages are. Each card
  carries a `data-setting` mark, and `workbench/hub/hubSearch.test.ts` checks the list and the marks against each other
  in both directions. An answer is an address ending in `#setting-<id>`. The page lands on the card once it has drawn it,
  keeps it in view while the cards above settle, rings it and gives it focus (`workbench/hub/settingAnchor.ts`), so
  the same address works as a link. The palette offers the same cards as "Settings: …" and "Sandbox: …" rows once
  something is typed. A search that finds nothing offers the palette's wider search for the same words.
- **Data protection.** `/sandbox/data-protection` (`features/sandbox/data-protection/`, maintainer and up) draws the
  daemon's compliance report as three steps (`?step=`), each a tile that says how it stands before it is opened.
  Protections: every measure, those in place, the optional ones with a link to where each is set, and the
  public-office preset's changes filed under the measure each switches (current → proposed, applied together by the
  owner or Full access after a confirmation). The guardrails' posture decides what the page asks for
  (`useRecommends.ts`): under Secure the preset leads as Recommended, ticked, and is counted on the tiles; under Comfort
  nothing is asked, what is in place leads, and the preset is Stricter settings under Advanced, unticked. Where data
  goes: under Secure the officer's list of recipients, what only the office can answer first, then every outbound path in
  use with its personal-data, shield and location facts; under Comfort a row per kind of place (what it receives, and who
  that is, each with its mark and country), with that list under Advanced, no fact on it a warning. Advanced ends with the
  places one switch would open. Documents: the three
  drafts in Polish or English, as Word or Markdown, with a note while changes recommended under Secure are unapplied.
- **Audit log.** Records' second page (`/sandbox/audit`; `/sandbox/activity?section=audit`, its address while it was
  Activity's last part, lands there), for the owner and maintainers (`features/sandbox/audit/`): whether the daemon's hash-chained trail is intact
  (`/audit/verify`), a period downloaded as the JSON Lines the daemon stored, and the records, filtered by who and by
  what was touched and paged backwards on asking. How it is kept is Keeping's (`retention/AuditKeeping.vue`), which the
  outside-copy chip and the page's last line open.
- **Roles.** `/sandbox/roles` shows square selectors with the selected role's editor below.
  `RoleSelector.vue` wraps `components/RoleTile.vue` (face, label, selected appearance) for renaming and removal
  directly on the selector. It saves a queued edit against its original role when the selection changes. A role
  is a posture a chat wears, not someone to talk to: a chat picks it on its composer's **Acts as** pill or with
  `@role:`, or routing matches one from its first message. The chat list neither groups nor scopes chats by
  role.
- **Live state.** Server state lives in vue-query, mirrored per user to IndexedDB so a reload paints the last-known
  workspace. What the cache cannot paint yet is outlined as it last looked. Each loading placeholder is drawn from an
  imprint `@intentic/ui` took of its content, stored in IndexedDB as one record per sandbox and view
  (`lib/skeletonPersistence.ts`). The active sandbox's imprints are read before the first route mounts, and every
  other sandbox's at the first idle moment, so a switch draws them on its first frame. They survive a new build,
  which the query cache does not, and a sign-out clears both, along with everything else the account left in this
  browser: the keys `app/storage/browserStorage.ts` declares as the account's (open chat tabs, the copy of unsent drafts, recent prompts,
  question and commit drafts, which sandbox was open), the transcript mirror in IndexedDB, and the sandbox scope's
  module state. The account's settings (theme, language, layout, every toggle) stay in its own partition for when it
  signs in again; deleting the account removes them too. One `/events` stream per active sandbox
  (`useSandboxLiveness.ts`) invalidates what each frame makes stale (`systemEvents.ts`). Push refreshes let an
  in-flight read finish and queue one catch-up when another frame arrives. Hello reannounces file, runtime, derived-text and repository changes with wildcard batches to recover
  frames missed while disconnected. Where the window reaches its sandbox over HTTP/1.1 (plain-HTTP loopback, or a
  WebKit engine on the loopback name), the browser gives the page six connections to it, and each `/events` and
  `/agent/attach` stream held one for its life. There the window opens one WebSocket to the daemon instead
  (`client/transport/muxCarrier.ts`, 2026-12-15): the streams and the JSON calls ride it as channels, and a browser's
  WebSockets come from a pool of their own, not the six. Uploads, downloads and whatever the daemon declines go over
  HTTP, and so does everything while the socket is not open; the streams are then rationed instead (`lib/streamBudget.ts`).
  Batching calls into one POST was rejected: a batch waits for its slowest call, and the window would have to hold calls
  back to gather one. Terminals, the browser view and the desktop view (the sandbox's own screen, or one
  window on it, which a maintainer can take over) use WebSockets opened with a short-lived ticket (`wsTicket.ts`); a terminal's and a window's media socket are spoken on a stream of the edge's WebTransport session where the sandbox
  row says the edge serves one (`client/transport/`). Each of them, and a connected account's browser window, rides one
  live socket (`client/session/liveSocket.ts`): minted, pinged, closed when silent, and redialled on one
  ladder that starts over when the sandbox answers again. A window's socket names castd's media
  socket (`media`), and the picture, sound, pointer, keys and clipboard are there, held by a decode worker off
  the main thread (`models/browsers/media/`): H.264 stripes drawn 1:1 in device pixels on an OffscreenCanvas and acked
  for castd's bitrate control, Opus played through an AudioWorklet jitter buffer. The socket asks for an exact picture
  (`lossless=1&packed=1`): the worker draws each of castd's frames only inside the rectangles it names, and draws
  castd's exact copy of a part of the screen that stood still once every frame sent before it has been drawn: raw pixels
  on the loopback shortcut, PNG tiles across a network (`worker/packedTiles.ts`), each answered so castd learns what the
  link has room for. On the loopback shortcut the jitter buffer's floor drops from 40 to 20 ms. The box castd is asked
  for carries the display's refresh rate, which a castd started with `--local-fps` runs a loopback viewer's screen at. A
  media socket that never says hello, or a stream this browser cannot decode, has the window's socket dialled again
  without `media=1`, and the daemon answers with why there is no picture. A daemon older than 1.468 may send pictures on
  the window's own socket, as the demo's recorded windows do: `models/browsers/videoSink.ts` is the one decoder of
  those. Where castd's hello offers one
  and the socket is not on the loopback shortcut, a peer connection straight to castd (`mediaRtc.ts`, WebRTC
  DataChannels signalled on the media socket) carries the stream and the person's input beside the socket, which stays
  as control and fallback; the worker believes pictures only from the carrier castd said its latest hello on. The
  owner's connected computers are reached the same two ways (2026-11-20, `models/sandbox/devices/remote/`): the
  sandbox's `remote.*` procedures hand out a computer's screen or a terminal on it as a socket path and a short-lived
  token, renewed before it lapses and handed to the open socket (`{type: "token"}`). The screen is that same media path,
  its peer gathering with the STUN servers the sandbox names so it goes direct across NATs, drawn full page on the
  Devices view (`?screen=`, keys sent as physical keys, Keyboard Lock in full screen). Its picture is a `<video>` where
  a peer opened, with castd's exact tiles on a transparent canvas over it (`worker/exactOverlay.ts`), so the box both
  stand in is held to whole device pixels; a terminal is a tab of the terminal panel dialled through its own door
  (`models/terminal/terminalDoor.ts`), kept per sandbox in this browser so a reload reattaches it. An extension's
  `api.terminal.openDevice({ device, container?, title? })` opens the same tab on the device card's native connection,
  the one its compose stacks use. For a container, the editor first checks that the sandbox understands the request
  (`remote.status`'s `acceptsContainer`). Closing the tab ends the session on the computer once the undo window expires.
  On a Windows computer the Remote access section also says whether its lock screen and administrator prompts can be
  reached (`remoteService.ts`): set up, set up at an older version, or not, with the one change a maintainer can make,
  which waits on the administrator's yes at that computer and is kept in the operations ledger, so leaving the page does
  not lose it. (2026-12-06) Below it, the computer's readiness for remote access (`DeviceReach.vue`, `hostReach.ts`)
  lists every setting that would put it to sleep, lock it behind a sign-in nobody away can give, or leave it with no
  screen, worst first, each with its fix: `remote.fixReach`, the lock-screen service's own row, an agent op, or a
  command to copy; Fix all asks for the Windows password first when automatic sign-in is among them. The Devices list
  raises the worst one as a concern that scrolls to the section.
- **Unsent words are the sandbox's.** What a composer holds (words, finished files, the model picked) is the
  conversation's draft, kept by the sandbox per person (`agents.drafts`), so every window and device opens the same
  composer and the board shows a draft card for words typed on another device. This browser keeps one optimistic copy
  per sandbox (`models/conversations/drafts/composerDrafts.ts`): composers write it at once and bind to it
  (`composerBinding.ts`), the other windows hear each change over the chat channel, and it is written to the sandbox
  once typing pauses, naming the revision it was edited from. When that revision has moved on, both sets of words are
  kept rather than one written over the other (`heldDraft.ts`). The window that wrote does not read the drafts back for
  the push its own write set off: the write's answer and the push both carry the sandbox's count of that person's draft
  moves, and a window that made every move up to the push's count holds them already (2026-11-06). A send names the revision its words came from, and the
  sandbox clears that draft as it takes the message, so the words go exactly once. Closing a chat moves nothing: its
  words stay its draft. Against a sandbox older than drafts, and while one cannot be reached, the copy is all there is,
  and it is written once the sandbox is back. (2026-10-20) Before, the words lived in each window's tab snapshot, moved
  into a per-browser "closed drafts" set on close and back out on reopen, and travelled between windows as previews:
  each move could drop or double them, and no other device ever saw them. The old set is read into the copy once.
  A draft card takes reactions too (`reactToDraft` in `models/fleet/agentActions.ts`, `agents.reactDraft`): the
  sandbox keeps the reader's marks beside the draft, not in it, so emptying the composer keeps them, and the first turn
  moves them onto the card. The copy holds them as listed (`draftReactions`), both draft card builders wear them as
  `reactions`, and a discard takes each back, since the sandbox cannot tell a discard from an emptied composer.
- **Work a person starts outlives the view that started it.** Adding a runner on a laptop, cloning a repo, landing an
  agent or changing a sandbox's plan keeps running on the server whatever the reader opens next. So its state (running or
  not, the lines it streamed, the answer, the refusal) is kept in the operations ledger
  (`workbench/operations/operations.ts`), keyed by what the work is about and stamped with the sandbox it began on
  (a key under `account/`, such as a plan change, is filed once for every sandbox), never in the component. Any view naming the same key reads the same run, so the page the reader comes back to still
  shows the build going and keeps its button held. A key is declared once, as a family that says what its runs hold
  (`` operationKey<LandResult>()((id: string) => `agents/${id}/land`) ``, `workbench/operations/operationKeys.ts`), so the
  view that starts a run and the one that reads it cannot disagree about what it holds; a plain string key still works.
  A start under a key that is already running does what its starter says (`busy`): `refuse`, the default, `queue` to
  run after it, or `coalesce` to join it (or take the place of the start waiting behind it). `runOperation()` answers
  which it was (`ran`, `joined` or `refused`); `startOperation()` keeps its old answer, undefined when refused. An
  outcome read where it ended goes when that view closes, as it always did. One that ended while no view in any window
  watched raises a receipt with a way back, which waits its turn behind a receipt already showing, and the outcome waits
  in its view until it has been seen. A view inside a hub also marks that hub's row while the work runs. A run may say
  two more things of itself (`operationFacts.ts`): the `machines` it works on, which turns their cards, their sandboxes'
  lines and the Connections tile (`models/sandbox/devices/work/deviceWork.ts`), and that it `endsInRestart`, which is how
  the sandbox's tile, the notification lane and the gate explain the silence (`models/sandbox/live/sandboxRestart.ts`).
  Both are read off the ledger, so a press is filed once, and work this window only watches is a held run
  (`holdOperation()`). A restart is also mirrored to localStorage (`operationRestarts.ts`), since the page can reload
  while the sandbox serving it is down.
  Whether a sandbox that went away came back on the new thing is asked by one follower inside the run
  (`followReturn()` in `followReturn.ts`): given how to read what answers now (`landed`) and how long each phase may
  last, it follows a rebuild or update of this container, a move to another computer, a hosted build and a rebuild from
  a checkout. What it needs to go on from after a reload travels with the run's restart (`follow`). (2026-12-21) Before,
  the hub row, the machines and the restarts had ledgers of their own beside this one, and each of those four a
  follower of its own. Every window
  has a ledger, and each tells the others what its own runs do (`operationWindows.ts`), so a reply sent from a
  popped-out panel is running in the main window too, and its button is held there. A run has one writer, the window
  that runs it. When that window closes, its running runs pass to a main window, which follows the ones it can find
  again and lets the rest go with the window. A family finds its work again by asking the sandbox what is still going
  (`reattach`); `startOperationReattach()` asks each family about the sandbox on screen and every one brought on
  screen after it, so a push still running after a reload is a run again (`models/workspace/push/pushOperation.ts`).
  Work no family can ask about asks the sandbox to keep a record of it instead (`record` in its options,
  `operationRecords.ts`, the daemon's `undertakings` routes). Such a start claims its key there first, so another
  computer's start of the same key meets it as busy. While the task runs the window renews the claim and reports its
  progress and lines, and the task's end settles the record. Where the work is one sandbox request, the task names the
  record on it (`report.undertaking` as the call's `context.undertaking`). The daemon then holds the record while it
  serves that request and settles it itself, so a reloaded window reads the real outcome. Each ledger files the
  running records under the scopes declared with `findRecordsUnder` as runs of its own: once per look, and again on
  the daemon's `undertakings` push. Such a run waits for its record to settle. The extension host declares `ext/<id>` for each extension.
  `useAsyncAction()` and `useConcurrentActions()` keep their state per caller; work that must survive a view belongs in
  the ledger.
  Questions (a confirm dialog, a form's inputs) stay the view's own. A commit from the Changes
  panels is a ledger run too (`COMMIT_RUN` in `models/changes/useChanges.ts`, the press as pressed kept as its
  progress), so a second press while one runs is refused rather than clearing the first one's record, and the press bar's one
  line is picked from every source that wants it by one function (`changes/commit/commitBar.ts`), so a panel opened
  again mid-commit draws the press as it was pressed and says it once. The press itself is one button that goes Commit,
  Queued, Committing, Committed in one place (`pressState` there, `CommitPress.vue`) and takes a click only at Commit;
  taking a queue back is the cross beside it. A commit known to have ended is laid over the review until the next read
  (`commitEndedIn()` in `models/changes/indexMoves.ts`), whoever made it.
  A step promised for later (a commit queued until its message lands, a fix queued until the agent's turn ends) is
  the sandbox's to keep and fire where it offers that (`changes/commit/heldCommits.ts`, `agents/review/heldFixes.ts`):
  the press records it there, every window reads it from one pushed list (the window that pressed says "Queued" from the
  click, ahead of the answer), and a runner (`startQueuedCommits()`,
  `startQueuedFixes()`) only says how one ended to whoever pressed it. Against an older sandbox the same runner fires
  it, never a `watch` in the view that took the press: that watch stops when the view closes, and the promise with it. Every runner is declared once in
  `shell/editorRunners.ts` with how long it runs, and the registry (`workbench/runtime/runners.ts`) starts it in an
  effect scope of its own, in the app's context, and stops it when that ends: `window` runs in every window (a
  popped-out panel's, the local face's, signed in or out); `session` runs while someone is signed in with a sandbox
  open, in the workspace's main window alone; `sandbox` is a `session` runner stopped and started again whenever the
  open sandbox changes, stopped at the switch itself, so it never follows a sandbox other than the one it started for.
  No runner runs twice, and no component starts one: a component's setup is the screen's lifetime, not the work's. Nothing a view owes the server runs after an `await` or in an unmount hook either;
  a view that emits once its work is done hands the work to the ledger and lets the ledger's run finish it. Settings
  that save as they are typed go through `workbench/autosave/autosave.ts` (one queue per record, flushed when the page
  hides, failures kept per sandbox), and an editor that writes a whole record back moves its draft onto the stored
  record as it changes (`workbench/autosave/rebase.ts`), so a field someone else changed meanwhile is not written back.
  The `view-lifetime` check holds this in components and composables (features, shell, the kit, the extensions): a
  server write or an `emit` after an `await`, a write a `watch` fires and a write on unmount are findings, a change is
  charged with those its base commit did not hold, and a site that must stay says why with
  `// allow(view-lifetime): <reason>`.
- **A sandbox waking is one change on screen.** Opened on a sandbox that is asleep, a page draws what it knows at once
  from the mirrored cache (the pane's frame says how old it is), holds the place of what it does not with that
  region's remembered look, and changes once, when the sandbox answers. Nothing it drew is taken away while it waits:
  a cached answer is not hidden behind `reachable`, a read with no answer yet is a wait and not "nothing there", and
  while a wake is known to be under way every wait it explains reads `starting` (`client/sandbox/wake/sandboxWaking.ts`,
  read by `overview/availability.ts`), not the stale, not-connected and not-responding words its clocks would otherwise pass through. The
  shell's notice is the one place the wait is named and timed. _2026-12-03: Settings opened on a sleeping sandbox drew
  its remembered look, then took half of it away (the overview's facts, the disk map), called the sandbox offline and
  its models not connected, then put it all back when it woke._
- **Data that is not here yet is drawn by `<Await>`.** A region draws a read's `Loaded` (`@intentic/extension-api`)
  through `<Await :of imprint>` (`@intentic/ui`), never from `isLoading`/`isPending`: a read held while the sandbox
  wakes is a wait (`held`, which no region times or retries), never an empty answer, and one its view has not asked
  for is never a wait.
  `useSandboxQuery` returns `loaded` beside the query, and every such read joins the region it is read in, whose host
  (a route, a hub section, an extension view) is an `<Await>` too. A view hands its read to that region rather than
  wiring its own wait from `SkeletonSnapshot`, `v-skeleton-source` or `useLoadingReveal`.
  A failed read is said as a failure, never as an absence or a default. Only a `ready` read can say something is not
  there: the read models (`usePanels`, `useCapabilities`, `useExtensions`, `usePublicOutbox`) hand out their `loaded`,
  not a "fetched or failed" flag, so the rail keeps the tiles it remembers, an extension page and Preview say the read
  failed with a retry, and Connections leaves an address alone while its list is unread. A page that would otherwise
  draw schema defaults (Keeping, Guardrails) or an empty drawing (Map) sits behind an `<Await>` of its read. A try a
  failed read makes by itself (an interval, a push) keeps the failure on screen; only a retry the person presses is a
  wait again (`useLoaded`, with `useSandboxQuery` keeping the failure through vue-query's reset).
  `isFetched || isError` cannot stand for an answer. _2026-10-20: under failing reads, four extension pages said their
  view was "no longer in the workspace", Retention showed "0 · forever" for every record, and the safety policy was an
  empty document with a Save that would have wiped the real one._
- **When the sandbox stops answering.** A failed `/events` stream starts a diagnosis (`features/sandbox/diagnosis/`):
  bounded probes of the sandbox's address (netd's own `/system/vitals`, which answers whatever state Node is in,
  plus an opaque reach check), the platform, a hosted machine's power state, this computer's loopback where no
  permission prompt is raised, and the report the machine it runs on posted (`hostReport`, written by
  `ic sandbox fix`). `diagnose.ts` names one cause from them. A sandbox with any sign of life is **busy**, never down:
  the tab does not say Offline, no card shows for 90 s, the watchdog stretches to 30 s, and a restart is offered only
  after five minutes, among "other options". Everything else gets one sentence and at most one thing to press
  (`presentation.ts`): the platform's restart or rollback for a machine we run, and for the owner's own machine one
  command, `/fix`, which runs `ic sandbox fix` there and reports its progress back to the panel through a fix code
  (or `intentic://fix` in the desktop app). The recovery panel (`gates/SandboxRecovery.vue`) shows when the diagnosis
  found a way back, never on a timer: inside the connecting gate on a screen with nothing to paint yet, and as a card
  in the notification lane everywhere else. Both read one answer to which screen that is (`gates/established.ts`).
  (2026-12-15) The panel is three things: the chain, what the machine checked (`diagnosis/MachineChecks.vue`: each
  finding named in the reader's language with who closes it, the remedy only for a step that is the reader's, and one
  line of what it found fine; where the machine sent nothing, what a sibling sandbox on it sees, `checkWords.ts`
  `doorChecks`), and ONE press picked by where the reader is: the app's own fix where the window has reached the
  sandbox over loopback, a restart pressed through a sibling that reaches its machine, else the command for it. The
  rest (the command typed instead, restart and rollback alone, Repair, an agent on this computer) is under "Other
  options", every command there following one shell choice.
  Every wait that ends by itself carries its own clock (`components/progress/ProgressMeter.vue`): an estimated
  bar drawn from how long that kind of wait usually takes (`USUAL_MS` in `presentation.ts`), how long it has run, and
  when the screen stops waiting, which is the diagnosis's own patience constant, so the time the words promise is the
  time the way back appears. The raw facts behind the sentence (`diagnosis/details.ts`: the failure, the probes, the
  machine's report check by check) sit behind "Technical details". (2026-10-26) A sandbox whose own address is this
  computer's loopback (the desktop app's offline copy of the editor lists them at `http://127.0.0.1:<port>`) that does
  not answer is **loopback-down**: its container or the Docker/WSL port forwarding, never a network, a VPN or
  `*.sbx.intentic.dev`, and the details say the platform was not used rather than "ok". A blocked address is named as
  it is, the owner's own domain included. (2026-10-27) A page back from a sleep, or a browser whose network came back,
  redials at once when the stream has said nothing for longer than its watchdog allows, and starts the retry ladder
  again (`redialIfQuiet` in `useSandboxLiveness.ts`); a break waits at most 3 s on the platform's sandbox list before
  its next attempt.
- **One progress model.** Everything that shows how far along work is reads `components/progress/progress.ts`: how
  long it has run, how long it should take (`expectedMs`), when the screen gives up (`giveUpMs`), and, where the work
  counts for itself, how much is done (`measured`: docker's layers, the steps a rebuild has passed). The bar is that
  count when there is one and an estimate from `expectedMs` otherwise, and the estimate never reaches full. A gate's
  wait, a long press (`<ProgressMeter>`), a rebuild or update drawn as its steps (`<StagedProgress>`) and the commit
  field's drafting ring all read it; none keeps its own curve. A ledger run declares its expectation where it starts
  (`RunOptions.expectedMs`/`giveUpMs`) and is drawn through `useOperationProgress` (`OperationView.meter`), and the
  ledger keeps the give-up: at that moment the run's signal aborts and it ends as failed.
  _2026-09-30: replaced a panel that appeared after two minutes of silence with three commands (restart, rollback,
  doctor) for the reader to choose between. It was shown to sandboxes that were only busy, and the choice was the
  reader's to get right._
- **Too old to open.** A sandbox whose daemon is older than `OLDEST_SUPPORTED_DAEMON` (the contract's floor, read off
  the head of the hello's `build` by `useDaemonVersion.ts`) gets one page in place of its own, `gates/SandboxTooOld.vue`:
  which version it runs, the oldest this app works with, the Sandbox page's Update card and the update one-liner. A
  checkout's build (`0.0.0`) is never too old. Above the floor, a call onto a route the daemon lacks fails in words
  naming the part of the app (`routeAreas.ts`, the Sandbox page's area names), never the route's id.
- **Older sandboxes.** A view drawn from fields an older daemon does not send never rebuilds them from what it did
  send. It shows what was served as served, and `SandboxOutdatedNotice.vue` says the sandbox needs an update, what the
  view lacks until then, and how to update: the sandbox page's Update card, or `ic sandbox update <slug>` for a sandbox
  installed by hand. The chat's accounts read "older" off the routes the daemon advertises (`supportsRoute`,
  `accountsOutdated`): `agent.switchAccount` arrived in v1.313. On such a sandbox no held turn is offered another
  account, and the model picker, the continue card and Sandbox ▸ Models say it needs an update. An account's verdict is
  never taken from the daemon as it stood: every surface asks one door (`models/providers/usage/usageStatus.ts` `accountState`,
  `modelCapacity`, `liveUsage`), which judges by the contract's rule at the sandbox's clock. Its facts are each
  provider's capacity as the daemon judged it whole (`ProviderCapacity`, pushed on `/events` `capacity` and read on
  `usage.capacity`, held in `providerAccounts.ts` `providerCapacities` by highest `seq`), or, against a daemon from
  before capacity, the account lists, readings and refusals it assembles itself (`doorFacts.ts`); a development build
  warns where the two disagree. A computed asking with no clock of its own is asked again at the capacity's `validUntil`
  (`verdictClock.ts`). Where a turn naming no account runs is the daemon's answer (`usage.placement`, asked with the
  chat's loop and narrowed by the daemon to the accounts this person may run on, cached under its `rpcKey` and staled by
  each capacity frame, `daemonPlacement.ts`; the capacity's sandbox-wide `placement` until it lands); the window's own
  `preferredAccount` prediction stands in only against a daemon without the route, where a daemon from before the
  narrowing names an account this person's rows leave out, or provisionally until the answer lands, and is then never
  named on a turn. 2026-11-19: each window used to assemble its own picture from four reads that
  arrive apart, judge it on its own clock with its own account filter, and predict placement from verdicts that cannot
  see what already runs on each account (the picker ticked one account while the daemon's load-aware Claude pick ran
  the turn on another); rejected for the daemon's judged capacity read through one door. A provider the daemon reports
  `degraded` (an outage or a throttle, and when it is tried again) is said in the model picker's provider lane and the
  composer's status line (`degradedNote.ts`). The editor sends a session id only for a conversation the daemon has no record of (a past session opened
  from the history menu), and reads the account a failed turn ran on only off its error frame. Nothing else is guessed
  either: a card without `awaitingWake` is not waiting on a wake, a reading without `memoryRoom` warns of nothing, and a
  device row's card is its own `card`, never parsed out of its key.
- **A folder on this computer.** The desktop app's local face reaches a sidecar, not a daemon, whose hello says
  `surface: "folder"` and lists only what it serves (`useDaemonRoutes.ts`). The file tree offers no verb whose route is
  missing (`VERB_ROUTES` in `entryMenu.ts`) and none whose seam the window leaves out (`fileVerbSeams.ts`: a terminal,
  extract, download, a ZIP), so a folder window renames, moves, copies and deletes (to the OS trash, with no in-app
  undo) and offers "Ask an agent about this". Files dropped from the system's file manager land in the folder row or
  home tile they are dropped on, and anywhere else in the window in the folder itself (`useRootDrop.ts`, the
  workspace's own floor), as writes alone: the upload queue skips the unchanged-file diff, the archive and the install,
  which a folder does not serve. The home's project button opens the native folder picker in a local window, labelled
  "Open a folder…"; in a sandbox it opens "Bring a project in" and its import choices. A folder chosen through that
  button opens in its own window, keeping this one's unsaved edits. A document's own window takes no drop. A refused call says the feature is not there for a folder rather than
  asking for an update, and a recording plays from its bytes over `/workspace/raw` where no media ticket is minted.
  `local/` holds the window's own parts: its shell (`LocalShell.vue`, the sandbox shell's rail from
  `shell/rail/iconRail.css`, behaving as the sandbox shell's rail does: the workspace's own logo (`features/sandbox/gates/SandboxSwitcher.vue`),
  standing on This computer and a door to its own page as a sandbox's is to its settings, the other sandboxes under it
  (`shell/rail/OtherSandboxes.vue`), a tile each up to three and the workspace's cluster past that, which unrolls the rail onto every sandbox
  (`LocalMasterRail.vue`, the sections in the bookmark `LocalSectionPicker.vue`), all reading `switcherPlace.ts`: the
  account's sandboxes come through the app, so a tile, or its menu's Settings, opens the workspace on that sandbox or
  on its settings, where it is removed or left; which of them are awake, at work or waiting for the reader comes
  through it too, since only the workspace's page can ask a sandbox: `models/home/useSandboxPresence.ts` answers both
  windows, and `shell/rail/thisComputerRail.ts` is the workspace telling the app), Files with the folder menu on the folder's
  name (`LocalFolderMenu.vue`: open a folder, and the folders opened lately; one opened in the window's place is moved
  to in place by `folderSwitch.ts`, as the editor's own sandbox switch to `local-<id>`, crossfaded with no reload), Browser and Terminal
  (`local/browser/`, `local/terminal/`: the sandbox's own tab strip, address bar and terminal panel over what the app keeps,
  [browser.md](../../docs/architecture/browser.md)), the views the app adds, and at
  the foot the sandbox shell's own account control `shell/AccountPanel.vue`, or the sign-in `LocalAccountTile.vue`
  before there is an account), the workspace's own keyboard dispatcher over the one command registry (`useKeybindings`:
  Ctrl+P, Ctrl+Shift+F and Ctrl+W bound by Files, Alt+1–9 by the switcher, Alt+↑/↓ over the rail, every one in the keymap), the close guard for unsaved edits, held by the shell so a close is asked about
  from any screen of the window (`unsaved/useUnsavedGuard.ts`), a project folder's Bring back section (`bring-back/LocalBringBack.vue`, drawn only when a check the window runs on its own,
  on arrival and on focus, finds changes to bring back), and the way to a folder's own
  sandbox: one page, `setup/LocalSandboxSetup.vue` at `/sandbox-setup`, worded by `setup/setupView.ts` and driven by
  `useLocalProject.ts`. Before the press it says what the sandbox involves (the folder, what its first copy carries,
  where it runs, how long making it takes by the setup's own plan, who it is for, what to beware of) and asks once;
  after it, the same page follows every step to the open sandbox: the sign-in where nobody is signed in, which carries
  on by itself once the browser hands back; the agent's house going up with the setup's real phases (`AgentHouse.vue`,
  `agentHouse.ts`) over the setup's own measure, how long it has run and roughly how long is left
  (`setup/SetupMeter.vue`); the copy; and Open sandbox. Its steps are ticked off as they go (`journey/`). The page
  holds nothing back: Files is a press away, and while the folder is on its way the page has a tile of its own on the
  rail beside Files (`LocalShell.vue`), spinning while the work goes on, marked for attention when the reader is needed
  and ticked once the folder is in. _(2026-10-21) It replaced a dialog that went away on the press and a card in the
  notification lane that could not be put away and showed no measure of progress; and every folder now becomes a
  sandbox of its own, made by the app on the press (its folder_setup.rs), where every folder went into the one sandbox
  the app kept for the whole computer._ A new Windows PC's own first-run setup (the PC check, the setup, the sign-in,
  the download, the first task) is the desktop app's, drawn on its Devices view from `LocalOnboardingHost`
  (`localHost.ts`); the shell's own Agents view that held it was removed on 2026-10-12. The folder's own button at the
  foot of the window says what the sandbox is doing while it is doing it, or what it waits for ("Waiting for Docker",
  "Sign in to continue"), and its press shows the page, where that is done (`setup/setupView.ts` `folderButtonOf`,
  `setupAction.ts`). The rail's top holds
  the account's sandboxes, the only other places the window goes, in the order the reader arranged them on Home (the
  workspace's, as it last told the app: the window's own storage never saw that drag, so tiles are not dragged there),
  with the same digits for the same places as the workspace: Alt+1–9 the sandboxes, Alt+0 this computer from the
  workspace, and Mod+Alt+H unrolling the rail onto all of them and folding it back. Unrolled, This computer is its first
  tile, lit, being the place on screen. With none listed, the add tile stands where the cluster would, the sign-in
  first while nobody is signed in. Until 2026-11-10 the logo raised a list of the sandboxes on hover, which only this
  window had. What only the desktop app can answer (the recent places, whether there is an
  account, who is signed in and the sandboxes as the workspace last told it, its Devices view, and the account itself)
  comes from the host it installs before the editor runs (`app/environments/localHost.ts`); a page without one gets
  the link-only host. The account is `client/auth/useAccount.ts`: in the workspace the editor's own session, in a local
  window the one the workspace signed in with, which the app asks the platform about for the window. A local window's
  editor runs as a placeholder for its folder, so the account is kept apart from it: the account menu, Settings and
  the plan read `useAccount`, and a sign-out or a refused call ends the account and never the folder's session
  (`useAuth.ts` skips its teardown there). The workspace's switcher is what tells the app those sandboxes
  (`announceDesktopRoster` in `app/environments/desktop.ts`), and a sign-out tells it there are none. Who is signed in
  the app also learns from every session answer it carries (the desktop app's account.rs), so a local window's account
  check, the folder's page and the folder's setup all go by the platform's own answer. A sandbox picked
  there reaches a workspace page already loaded without a reload: the app calls the opener the page registered
  (`installDesktopOpener`), and `openInPage` (`router/index.ts`) selects the sandbox the path names and routes there.
  The general Workspace button asks for `/` explicitly. Before the shell puts an account on Home's first run, it confirms
  a cached list with no working sandbox against a fresh platform list; a sandbox connected while the page was hidden
  opens through the workspace's connection flow.
- **The desktop app signs in over the view.** In the app's workspace window (`app/environments/desktopWorkspace.ts`)
  nothing navigates to a sign-in screen: a router guard (`router/signInPlace.ts`) turns every trip to `/login` into a
  dialog over the view on screen (`features/auth/SignInDialog.vue`), or over Home when the page has nothing on screen
  yet. The browser's hand-off coming back to a page already up is redeemed in that dialog, and the sign-in then enters
  its destination through the shell's own entry guards. A session that lapses keeps its view under the dialog and is
  entered again by a reload once signed back in. A sign-out lands on Home's first run. Browsers keep `/login`.
- **Routes.** `/login` sits outside the shell; `/setup` is only a redirect to Home's ask for a new sandbox
  (`router/setupRoutes.ts`, below), kept for old links. `/start/hosted` is the cloud entry every "Start in your browser"
  on intentic.dev links to (`router/hostedEntry.ts`): it signs a visitor in and comes back to itself, opens the reader's
  own cloud sandbox when they have one, finishes one left unfinished, and otherwise lands on Home's ask with a machine of
  ours picked; a tier in its address (pricing, checkout coming back) always means a new machine. Everything else lives under `/` in
  `WorkspaceShell.vue`, guarded by `requireAuth` and `requireSetup` (`router/shellGates.ts`). The bare address opens
  **Home** (`/home`, the master view below) on a desktop, for everyone but a guest of a box, whose way in is its chat.
  A phone and the Android app's WebView open on the board of the sandbox open last instead (`lib/routes/firstScreens.ts`
  `rootLanding`; _2026-11-21: on a phone Home is only a list of sandboxes, and the owner wanted the rail and the
  chats_). `/home` alone
  also opens signed out, with its first run and no account registry or plan reads. Its Add sandbox action asks for
  sign-in and returns to `/home?add=sandbox`, the address of Home's new sandbox (below). The shell renders `ShellDesktop.vue`
  (rail, side panel and terminal) or `ShellMobile.vue` (one screen at a time). An account with nothing to
  open lands on Home's first run rather than on setup (which used to start a machine the moment it arrived), in the
  desktop app's workspace too (`app/environments/nothingToOpen.ts`); the desktop app itself opens on This computer's
  Agents instead when the workspace has no sandbox to open, and its local windows' bare address is that page in the
  main window (`lib/routes/firstScreens.ts` `localLanding`, 2026-12-08). An unfinished setup of the reader's own is offered by name on
  that first run and finished in place, in a tile of Home's rail, in a browser and the desktop app alike. A link naming a sandbox (`/?sandbox=<id>`, the
  desktop app's, for a synced folder or a sandbox picked on a local window's rail) opens the shell inside it, on
  the screen it was last left on or its board (`sandboxEntry`), if the account lists it, and otherwise says that
  sandbox is not on the account any more; the id leaves the address either way (`router/sandboxArrival.ts`). Picked on
  This computer's rail unrolled onto every sandbox, the link says so (`&rail=unrolled`) and the sandbox opens in Home's
  frame instead, lit among the others, as a press on its tile there does. From the press on This computer until the
  reader is back, the workspace's rail lights This computer's tile (`models/home/thisComputerAway.ts`), so the frames
  the app shows before its open lands are the rail the reader pressed on. A desktop window on a local folder builds another table instead: `/` is
  `local/LocalShell.vue`, with `workspace/:path*` (the folder), one route per view the app adds (`device`) and
  `settings/:tab?`, the same Settings hub, open while there is an account. There it leaves out Notifications (a
  sandbox's), and Data hands deleting the account to the workspace, which knows every sandbox it must leave first. The
  routes are kept in the hash (`files/local#/device`), since the app serves that page at one address only.
- **On Intentic OS.** When the desktop app is a machine's whole screen (`osShell` on `__INTENTIC_DESKTOP__`,
  `shell/os/osShell.ts`), `ShellDesktop.vue` and `local/LocalShell.vue` take a top row for one thin system bar
  (`shell/os/OsBar.vue`) across the whole screen, the rail and the columns under it. The bar holds what is the
  screen's, cut from the rail's material so the two are one frame round the page: in its top-left corner over the rail,
  empty until the pointer is on it, the desktop (Super+D); then the places the screen can go into, This computer
  (Super+0), every sandbox in the reader's order, which is Super+1–9's, and the add tile; in the middle the day; on the
  right this computer's state as the app pushes it (`intentic-os-status`), each sign a press that opens This computer
  at its card (the sound at Sound), and the account control (`shell/AccountPanel.vue`, `place="bar"`), or signed out a
  Sign in button. The rail holds what is the place gone
  into's own: a sandbox's apps, with no logo and no others' cluster, or This computer's sections, and it never
  unrolls. The desktop has no rail at all (`features/home/osDesktop.ts`): Home marked as the desktop
  (`/home?desktop=1`, which the app shows in the desktop's own Space), or Home with no sandbox to open, draws the
  wallpaper alone (`features/home/OsDesktop.vue`) and the shell hides the rail and the chat beside it. Going into a
  place opens nothing in it yet: a sandbox's Space is Home of it marked the same way (`/home/<sandbox>?desktop=1`,
  where the app's `/?sandbox=<id>` lands on this screen, `router/shellGates.ts`, and Home's bare address goes), its
  rail over the wallpaper with no chat column; pressed from a view of another sandbox, it lands on that view of this one
  instead (`models/sandbox/sandboxScreen.ts` `sameViewIn`), or on its Agents board when that view is an extension's this
  one lacks (`features/extensions/ExtensionHost.vue`); This computer's is its window's `desktop` route
  (`local/LocalDesktop.vue`), where the app shows it on a bare press. The wallpaper
  (`skins/wallpapers.css`) is the system's ground: the bar is frosted glass over it and the desktop is the picture
  itself, while the rail stays its own solid material, so system and sandbox read as two layers. With the wallpaper
  set to None the bar wears the rail's ground one shade deeper, as before. Its places are marks only with no ground
  behind them, the one the screen is in at full strength and the others dimmed (on the desktop no sandbox is lit), each
  sandbox's count small in its tile's upper right corner and whether it is awake as a dot in its lower right
  (`components/rail/SandboxPresenceDot.vue`, from `client/sandbox/wake/sandboxPresence.ts`: green awake, green pulsing while
  its agents work, red not answering, nothing asleep). The app's rail, Home's list on a phone and the phone's sandbox bar
  wear the same dot in the same corner, and everywhere only a sandbox that cannot be reached now is faded, so one asleep
  never looks broken. Since the rail draws no logo there, the bar keeps what the logo does
  besides drawing (`features/sandbox/gates/switching/switcherDuties.ts`), and a press on the open sandbox opens its settings. A
  press on This computer in its own window opens Devices. A press on another place is an `intentic://shell` link
  (`open=desktop`, `open=device`, `open=sandbox&id=…`), so the app moves its window to that place's Space; the desktop's
  corner is drawn only when the app says it takes `open=desktop` (`osDesktop`) (docs/architecture/os.md, "The screen").
  A press on one of the signs on the right (the network, the sound, the battery, a staged update) asks the app for that
  sign's small panel under it (`intentic://shell?panel=sound&x=…&y=…&w=…`, `shell/os/osShell.ts` `openOsPanel`), which
  the app draws in a window of its own since this page can change no setting, and the sign is lit while the app says
  its panel is up (`intentic-os-panel`); an app that does not say `osPanels` gets This computer at the sign's card. The account's menu there has System settings
  (`intentic://shell?open=settings`) in an app that says `osSettings`.
  The bar's + is in This computer's own window too, where it sets up a folder of this computer as Home's does
  (`features/sandbox/gates/switcherPlace.ts` `useFolderPlace`).
  A sandbox's tile dragged along the bar to its right end, or pinned there from its tile's menu, is the one whose apps
  stand before the signs (`shell/os/OsDock.vue`, `shell/os/osDock.ts`; docs/architecture/os.md, "The screen"), which
  This computer's own window does not draw. The pick is kept per account in this browser
  (`models/home/dockedSandbox.ts`) and named to the app on the roster link (`docked=`), so the app leaves that sandbox's
  windows on the Space on screen. Where the sandbox runs decides what is pinned. If it is on this computer (this
  browser has reached it on its loopback port, `client/endpoint/onThisComputer.ts`, or the probe, `useEndpoint.ts`
  `probeWhereItRuns`, just did) and the reader owns or maintains it, its apps (`system.screenApps`, asked again when the
  pointer comes onto them at most every 30 s), a press starting one through its daemon (`system.launchScreenApp`,
  `shell/os/osLauncher.ts`) where the reader is. A refused start is a notice with its reason. It also offers, once when
  pinned and from its apps' menu, the setup that opens System settings at Sandbox windows
  (`intentic://shell?open=device&card=screen`, only in an app that says `osDock`). Anywhere else it is the sandbox's
  logo and name, one press into its agents from wherever the reader is.
  The pinned sandbox's browser is the screen's browser (2026-12-08, `shell/os/osLinks.ts`): the app hands every web link
  out of it to this page as the cancelable `intentic-os-open-url` event, which the dock claims, then asks the sandbox
  which app a link opens in (`system.screenApps` `browser`, the dock's reading while it is under 30 s old) and starts it
  on the address (`system.launchScreenApp` with `url`), a new tab in a running one. Where that cannot happen (nothing
  pinned, the sandbox elsewhere or shared below maintainer, not let draw here, no browser, a refused start) the link
  opens on the app's link card (`intentic://shell?peek=<page>`), with a notice only where it helps: always for a
  failure, once per sandbox for one not let draw here (with the setup press), and the rest only when the reader pressed
  the card's Open in browser.
  That screen has no system browser, so Google's sign-in, which the app otherwise hands to one, is finished on the
  reader's phone (2026-12-21, `features/auth/phone/`): every sign-in surface the app draws
  there (the dialog, `/login`, an invite, the sandbox's sign-in wall when the sandbox wants a Google proof) shows a QR
  code beside the emailed code (`client/auth/waysIn.ts`). The page mints the desktop hand-off's attempt itself (a
  verifier it keeps, its SHA-256 challenge and a nonce), and the code opens `/desktop-auth?state=…&challenge=…&phone=1`
  on the phone, which signs in there as it would for the app, parks the hand-off and sends no `intentic://` link back
  (`phone/phoneLink.ts` `openedOnPhone`). The screen asks `desktop.pending` by its verifier every three seconds while the
  code is up (ten minutes a code, then a press draws a new one) and redeems what it finds in place, as the app's own
  hand-off is (`signInDialog.ts` `arriveFromPhone`, counted `via=phone`), so a fresh Google proof reaches a sandbox bound
  with Google. _(2026-12-05 to 2026-12-21) The emailed code was the only way in, with a line saying why Google was not
  there: an account bound to its sandboxes by Google signed in and then met its own sandbox's wall._ The emailed code is
  shown even by a platform that says it offers Google only. A sandbox's no-access gate offers Try again rather than
  Switch Google account, and adding an account and Settings' Link Google are not offered there.
  The sign-in's page, and a link the pinned sandbox's browser cannot take, open on the app's own link card over it (the
  desktop app's `windows/link_card.rs`).
- **On a phone.** `ShellMobile.vue` shows one screen at a time, and has no tab bar. The first screen is the agents
  board of the sandbox open last (Home's list of sandboxes only with none open yet; `rootLanding`), with the desktop's
  rail down its left
  (`shell/MobileRail.vue`, its tiles and badges from `shell/rail/sectionTiles.ts`): the sandbox's
  logo on top, which opens the Menu page (what the sandbox needs, switching sandboxes, who is here), then the sections
  the desktop rail would keep (`shell/rail/railSplit.ts`: the permanent ones, the ones pinned on this phone, any while
  it badges), at a finger's size (`phoneRailFrame` in `shell/rail/railFrame.ts`), a More tile whose sheet holds every
  other section with its pin, the terminal, the Sandbox hub and Connections (`shell/rail/phone/PhoneRailMore.vue`),
  and at the foot the desktop's own avatar control (`shell/AccountPanel.vue`: Settings, Discord, sign out). The rail never
  scrolls: drawn whole it was thirteen unlabelled tiles that did (2026-11-23). With more than one sandbox to go to, the
  sandboxes run along the board's foot instead (`shell/rail/phone/PhoneSandboxBar.vue`), the open one plated among them
  and opening the Menu page, each other one switching on a press and carrying what waits for its reader there, and the
  rail starts with the sections. The board there draws only the lanes with something in them
  (`features/agents/board/view/phoneLanes.ts`), and none of the geek metrics. Under the chat's composer only the
  refusal and running jobs stand; the cache, context and allowance readouts are the desktop's. A
  conversation opens over the whole screen from its card and goes back by its own arrow; every other page gets the
  shell's back arrow, which falls back to the board (`lib/routes/phoneScreens.ts`). The Sandbox and Settings hubs open on an index of
  their sections, grouped as the desktop rail groups them, and each section is a page with a way back to that
  index (`workbench/hub/hubDrill.ts`). The Menu page uses the same grouped rows (`shell/MenuRow.vue`). A card's or row's
  own buttons fold behind one ⋯ that opens a sheet (`OverflowActions`). A screen's one create button floats over its
  corner (`FloatingAction`): New agent on the board, upload in the file tree. The review's Land button sits under the
  Changes tab instead of in the header. _2026-09-29: an index page, not a strip of section chips wrapping above
  every section. With extensions installed that strip was seventeen chips over every page of the sandbox hub._
- **A paired phone's rules** (2026-12-22, `features/phones/`, the wire in the contract's `schemas/phone-rules.ts`). One
  page for both people a phone has, told apart by the daemon's `manages`: whoever manages it (the owner or Full access)
  sees whether it holds, answers what waits for them and edits; the person who carries it reads the same rules and asks
  for more time. `/s/<sandbox>/phones/<phone>` is reached from the phone's card in Connections and
  its row in Devices, and `/home/<sandbox>/phones` from the chat's status line at home and from the account menu, both
  drawn only for someone whose phone it is.
  - The page answers in one order: holding or why not (`models/phone-rules/holding.ts`), requests, apps closed for a while
    (`PhoneClosures.vue`, with a form to close some and the agent's own among them), rules, what it
    reports, what an agent may do by itself, whose phone it is, and what the phone reported, by day. A phone whose app
    cannot hold rules and has none shows only that.
  - Every rule is said by `models/phone-rules/phoneRuleWords.ts`, on the page, in the organisation's list and in an agent's
    ask to change them (`features/needs/phone-rules/NeedPhoneRulesBody.vue`), so a rule reads the same in all three. The list and its
    editor are `parts/phone-rules/`; the organisation console edits its `phoneRules` with them.
  - A save carries the `revision` it was made on. A stale one shows what changed meanwhile and saves only when asked again.
  - A phone let go while it is away stays managed until it hears of it (`config.managed` false over a `held.management`
    still `accepted`): the page says it is not released yet and keeps the recovery code within reach.
  - Managing a phone is refused while its user's agents can run commands here (`agentsRunCommands` in the contract, which the daemon refuses by too), and the
    switch says so with a link to that person's access. A phone their assistant cannot reach is said by its user's row
    (`models/phone-rules/assistantReach.ts`), one press from being let in where the assistant wears a role.
  - `/phones/connect` (`ConnectThisPhone.vue`) is where the Android app's "Agent on this phone" lands: signed in on the phone
    itself, it makes the phone's card and pairs it in one press, with no code to scan
    (`models/sandbox/devices/connectThisPhone.ts`).
- **An assistant somebody else guides** (2026-12-22): a person whose access is their assistant only can be given a role for
  it on their row (`AssistantRoleField.vue`), or a new guide made from a starting prompt
  (`models/sandbox/roles/guideRole.ts`). What is not theirs to do in it, such as stopping what the owner asked for, reads
  as set by whoever set it up (`guided` in `client/sandbox/access/`).
- **A hub in a narrow pane.** On a desktop whose pane is too narrow for the hub's rail beside the page (under 48rem, as
  beside a docked chat), the rail folds to the row it has picked: one control names the open section, in the rail's
  raised look with a chevron, and opens the rail's grouped index as a popover, with the search beside it. While another
  section has news, a dot on the control's corner wears the most pressing tone among them
  (`workbench/hub/HubSectionSwitcher.vue`, `hubNewsElsewhere` in `hubNav.ts`). _2026-12-08: not every section as a chip
  wrapping over three or four lines above the page._
- **The agents board between a phone and a desktop.** The board measures its own width, not the window's, so a docked
  chat counts. Under 48rem the lanes stack; from 48rem to 56rem it is two columns, Attention over Active in the first
  and Finished in the second; from 56rem it is three, and from 66rem three whatever the lanes hold (a 1600px screen
  beside the chat at its default width). Card titles are the chat's 12px. On a desktop a card's header keeps only its filing press
  (archive, close or restore) and one ⋯. The ⋯ opens the same menu a right-click does, and the card's other presses
  (rename, add a reaction, review) are rows in that menu. That menu, an agent page's session menu and the chat list's
  row menu are one definition (`models/fleet/presses/agentMenu.ts`, its presses in `useAgentMenu.ts`): every row reads
  the same in each, and a surface adds only what its own UI answers (a rename field, the reaction picker, the hand-over
  dialog, the discard confirm, closing a tab) and leaves out what it already draws (the page's Land, its name chip).
  _2026-12-19: three menus had drifted apart, the same row worded three ways and placed in three orders._ A touch screen too wide to count as a phone, such as a
  tablet, shows the ⋯ without hover. _2026-10-15: three columns from 48rem, with a hidden 30px seat per press, left a
  card's title some 60px on a small laptop._
- **The agents board squeezed by a wide chat.** The chat may take 95% of the window, so a stacked board can narrow to a
  sliver, and its cards step down with it (`features/agents/board/view/boardGrid.ts` `CardFit`). Under 20rem a card's
  title takes its whole width, its time and standing move to the line under it, and of its presses only the one it asks
  for stays (answer, land, resolve). Under 12rem the title goes under the progress ring and every press moves to the
  card's menu. Under 7rem a card is its ring alone, with the title's initials, a dot while it needs the reader, and the
  title in its hover; a lane is its glyph. The header folds too: the owner filter becomes a picker, and the search field a
  glyph that takes the row when pressed. _2026-11-23: the row card kept its time and standing beside the title at any
  width, which cut a 240px board's titles to a few letters, or none._
- **The board and the chat, one page.** The chat stands at the right of every page; on Agents that makes the board the
  list of chats beside it, a card's press opening its chat there (out of its bookmark if it was tucked). A desktop's /chat
  redirects here, its query kept (`?focus=`, the desktop app's `?shellChat=`); a phone's is the conversation's own screen.
  Without a wallpaper (Appearance: None) the board lies on the chat's own surface rather than the darker canvas, so the
  two read as one page; its cards take the card ground's step (`styles.css` `.ground-card`), as the chat's rows do.
  New agent stands once too: the chat header's + while the chat is open beside the board, the board header's button
  while it is folded into its bookmark or in a window of its own (`chatPanelLayout.ts` `chatOnScreen`).
  Usage left stands once: in the chat's side rail, under its checklist, once the chat is wide enough for that rail,
  otherwise as the same one column at the foot of the board's Finished lane, which is then pinned to the board's visible
  height and shows only the cards that fit whole above it, the rest in its "N earlier" count, so Usage left never makes
  the board scroll. The column has no heading: its age, its re-read and its one warning mark ride the first provider's
  row, and the chat's own account is the row on the plate. Once Finished scrolls past that window (its "N earlier" pressed, the archive, a filter's matches),
  Usage left folds in place to one row, each provider's logo and the room its roomiest account has left, and a press
  opens the whole column there (`features/agents/fleet/Agents.vue`, `board/view/cornerFit.ts`, `chatPanelLayout.ts`
  `chatRailOnScreen`). A popped-out
  chat's window draws the same board on its left (`shell/window/FloatingBoard.vue`), and any navigation a press there
  makes goes to the main window. Tucked into its bookmark, the chat's composer floats over the page as the quick bar, so
  the agent stays a sentence away while the page keeps the window's width; popped out, the main window draws none, the
  other window being the chat. _2026-11-23: until then the chat could also live behind a rail tile as a full-window
  /chat, with a list of chats or the board in its left column and the quick bar on every other page. Removing that home
  took the quick bar with it for a few hours, which left a tucked chat no way to be written to without unfolding it._
- **The rail and its tools.** The rail's tiles are places a reader goes. What the sandbox is running sits at the folded
  rail's foot instead, over the account, as small tool tiles quieter and shorter than a section's
  (`shell/rail/tools/`): the terminal's toggle (always there for a developer) and Browsers (always there; behind it the
  app previews that answer, the agents' open browsers and the windows on the sandbox's desktop, since all three are tabs
  of one view). Neither moves: what changes is one dot in the corner, grey while something is live, amber while an agent
  waits on the reader; the count and the words are the hover card's. A standing state (a port open to the internet, a
  connected tunnel, the sandbox near a limit with geek metrics on) is a tile above them only while it holds, and the
  foot grows upward, so its arriving moves nothing else. The wake word and an Intentic outage are the device's and the
  platform's, not a sandbox's, so they stay above the account when the rail unrolls (`RailSignals.vue`); the sandbox's
  own tools fly into the bookmark with its sections. Geek metrics (Settings ▸ Appearance) draw CPU, memory and disk as
  three small meters in the Agents board's header only, beside New agent (`features/agents/metrics/BoardMetrics.vue`),
  their figures beside them on a three-lane board and in the hover otherwise, so the header keeps one row and the
  board its height; a press opens the full readout as a popover off them. Resource sizes use binary units (MiB/GiB). The panel separates
  the sandbox's counted working set
  (daemon, shared memory, counted file cache and kernel memory included) from process RSS grouped by kind or session: those groups
  overlap and are not an additive breakdown. Optional cgroup accounting shows measured categories and the inactive
  file cache excluded from the total; scope explanations stay in tooltips, including for older daemons without invented readings.
  _2026-10-08: the terminal, Browsers and the live app left the rail for a status bar at the foot of the window. As
  tiles they were always on (a closed browser still listed, a repo with a panel counted as running), and tightening
  them would have made the rail move with every agent turn. 2026-10-13: the live app, Browsers and Desktop chips became
  one Browsers chip. 2026-11-10: the status bar went: a full-width line under the page and the chat, mostly empty, for
  two chips and three gauges. The tools came back to the rail as fixed tiles whose dot is the only thing that moves,
  and the gauges went to the header of the one view they are about, rather than a strip of their own at its foot._
- **The side panel.** The rail owns the main area; the side panel (`shell/side/`, its tabs and views registered in
  `workbench/side/`) is where the reader looks at another section's
  things without leaving the one they picked. A reference (a file a chat names, a server a turn left running, an
  extension's side view) opens in its home while that home is the main area, and beside it everywhere else, as a peek
  the next one replaces unless kept. "Open in …" moves it into its home. The chat whose home is the side is the
  panel's lower part, under the tabs. A popped-out chat has a panel of its own, right of the chat where its checklist
  and usage strip stand while it is empty; "Open in …" from there goes to the main window, and a popped-out terminal
  or Browsers hands its references to the main window's panel. A phone has no side panel: there every reference
  navigates as before. A reference to a folder lists it (`SideFolder.vue`), and what is picked there opens in a tab of its
  own, so the folder stays to pick the next from. A file peek reads the copy it names (`VIEW_SCOPE`)
  without switching the Workspace's scope, and never edits, since the Workspace may hold the same path unsaved.
  _2026-09-29: peeks stack above the chat rather than sharing tabs with it. A tab would hide the chat that linked to
  the file, and typing to an agent while its preview updates needs both on screen. References from the side panel's
  own chat open beside, not in the main area as a side chat does in an IDE: that would let one click replace the
  section the rail picked._
- **Apps.** Every app the repositories declare (`.intentic/run.json`, or what Start finds) is a row of one view, the
  rail's Apps tile at `/ext/run` (`features/run/`, a core view: `core-views/coreViews.ts`): a lane for the sandbox, then
  one per connected computer. The sandbox's lane also lists what it serves that no file names, a port forwarded or left
  running for the person and a monorepo's `_apps/` instance. A row runs and stops its app; a running sandbox app's row
  opens its preview (a Browsers tab, below) and opens to its details, its address, ports and Share, the one call site
  of sharing an app (`models/runs/shareApp.ts`). Every port the sandbox listens on is Sandbox ▸ Ports, linked from the
  view's header.
  Beside the lanes stands an index of the places (`runIndex.ts`, `useRunIndex.ts`, `?show=`), once there is more than
  one: every app, what runs, what needs somebody, then each place, with how many apps are there and a point for the most
  urgent of them, and a field that finds an app on any of them. The page opens on everything and never reopens narrowed.
  A computer with nothing to list is a line under the others, and its own page lists what it could run. The repository
  picker in the header narrows what repositories declare, never the programs below. _2026-12-22: a remembered pick used
  to hide every installed program on each later visit, and an idle computer took a card as tall as a busy one's row._
  Programs with a window (Discord, GIMP, a Windows installer's app) live in the same view (`features/run/apps/`, one
  read: `nativeApps.state`, GET /apps, kept fresh by the daemon's `apps` push). Each lane starts with its dock, the
  programs installed in that place; pressing one opens it: in a window of its own when the
  reader is at the computer the sandbox runs on and that computer can show one (Windows with Intentic's engine, Intentic
  OS), else on the sandbox's desktop as a Browsers tab, which its peek offers either way (2026-12-22; `opensFor`,
  `seenOnThisComputer`). A running one has Quit in its peek, on its page and in its Browsers tab's toolbar, which turns
  into Force quit when the app stays open. Get apps in the header puts the catalog in the lanes' place (`?get=apps`), every tile answering for the
  place picked under "For", and an app's page in the catalog's place (`&app=<listing>`), one row per place with how it
  would run there and its one press: Install, Open, an install's progress, or a strip that waits on the reader (an
  installer's question, a failed install, a block one press lifts).
  _2026-12-19: the Run tile became Apps, one noun where the owner met panels, run targets, live apps, Ports and "See
  it". Its id stays `run`, so pinned tiles and links keep working, and the Browsers launcher stopped listing apps._
- **Browsers.** Everything live the sandbox shows is a tab of one view at `/browsers` (`shell/browsers/`): the windows
  of its own Chromium, streamed (`features/browsers/`); its desktop and each window on that desktop, streamed and
  cropped to the window (`features/desktop/DesktopTab.vue`, addressed `desktop://` and `app://<program>`); and the
  previews of the apps Apps opened, framed straight from their servers in the reader's own browser
  (`features/preview/PreviewTab.vue`). The strip leads with the reader's pins (apps, desktop, windows), set off
  by a hairline from the web pages of the window in front; what a tab is shows in its glyph and the glyph's colour (a
  app preview's eye is green while it answers, blue while it starts), never a word beside its title. The + opens a
  launcher (a web tab, the way to Apps, the desktop and its windows), and the start page offers the same. The toolbar is the browser's, with whatever the tab in
  front owns teleported into it (an app's Start and Stop, the hand on the desktop), and a phone frame for an app or a
  web page (`emulate` on the browser's socket). The view is one panel per window above the router
  (`shell/window/PoppablePanels.vue`), moved between `/browsers`, the side panel and a window of its own, never
  rebuilt: parked, a framed app keeps its state and the streams pause. Beside the section it draws no strip: each of
  its tabs (an app, the desktop, a web window) is a side tab of its own, all sharing the one view (a `shared` side
  view, `shell/side/SideBrowsers.vue`), so the panel's strip is the only one there. Its state (pins, the tab in front,
  opening one beside) is `workbench/browsers/`, which any feature may call; a tab's key is the route's tail
  (`browsersPaths.ts`). A web window reaches the view twice, in the browsers list and whole on its own socket's
  `state` on every change; the strip and the address bar draw from whichever copy has the higher `seq`
  (`features/browsers/activePage.ts`). The tab in front is the window's word for every viewer: a picked tab is brought
  in front for all of them, and the pick lasts only until the window says so, after which an agent switching tabs moves
  the strip with the picture.
  `/browsers/yours` draws the same view as the person's own browser alone (`browsersPersonal`, what Intentic OS's bar
  opens a sandbox's browser at): their own window's tabs and the + with no launcher, no pins, and the agents' windows as
  one chip at the strip's end that opens the full view on them (`features/browsers/StripWindows.vue`).
  _2026-12-09: the owner found the browsers agents run and the one meant for them "mixed up and presented in one view";
  the bar had opened a bare `/browsers`, which brought back whatever tab was in front, the demo site the editor then
  pinned on a first visit among them. Split by who the browser is for rather than by redrawing the full view, which stays the
  place to watch everything live in a sandbox._
  The address bar (`features/browsers/Omnibox.vue`, and the start page's box, its twin) ranks its suggestions here on
  every keystroke, from what the editor already holds: the profile's history (fetched whole once, then only what
  changed since, `omnibox/useBrowsingHistory.ts`), the open tabs, past searches and the engine's own suggestions, which
  join the list when they arrive and are never asked for an address (`omnibox/rank.ts`, measured at well under a frame
  for 5,000 pages). The first row is what Enter does: the page the text completes to inline ("192" to "192.168.0.168",
  the rest selected), a keyword's search (`yt`, `gh`, `w`, `npm`, `mdn`, and each engine by a short name), the address
  typed, or a search on the sandbox's `searchEngine`. Its keys are a browser's (`omnibox/useOmniboxField.ts`): ↑/↓,
  Tab to keep a completion, Shift+Delete to forget a page, Ctrl+Enter for `www.<word>.com`, Escape twice. The history
  page (`features/browsers/history/`, Ctrl+H or the menu) lays the same index out by day over whatever tab is in front,
  needing no page in the sandbox's browser.
  Bookmarks are the person's own (`features/browsers/bookmarks/`, the daemon's `bookmarks.*` and its push): a star at the
  address bar's end, filled for a page kept, which Ctrl+D presses (a page not kept is kept at once, onto the bar, and a
  card opens to rename it or file it in a folder); a bookmarks bar under the toolbar, off until the menu or Ctrl+Shift+B
  asks for it, remembered per device, its folders opening as menus; and a manager beside the history page in the same
  library, searchable, each bookmark edited or removed in place and dragged to a new place or folder. They feed the
  address bar: a bookmark is found never visited, ranks above plain history at an equal match, and its icon, or an open
  tab's for the same site, is drawn on its row.
  Point, beside Take over in a web window's toolbar (`features/browsers/pointing/`), lets the person show the agent
  something on the page. While it is on the page takes no input: a layer over the picture takes every pointer event,
  hovering draws the box and the name of the element under the pointer, a click picks that element and a drag picks an
  area, each numbered, with a note of its own and one for the set. Escape or Done leaves; Point and Take over are never
  on together (pointing hands a taken-over window back, taking over ends pointing). Send to chat puts the set into the
  composer of the conversation whose agent opened the window (the chat in focus for the person's own window) through
  the queue a dropped file takes (`features/chat/drafts/pendingAttachments.ts`, wired in `shell/browserAgents.ts`): one
  PNG per pick, the element outlined and numbered, and a text block with the page and, per pick, its role and name,
  text, a CSS selector, a Playwright locator and its box in CSS px. Nothing is sent until the person sends it. The page
  is read over the window's own socket (`inspect` and `capture`, `pointing/viewAsks.ts`), answered by the daemon's
  `browser/pointing/` from CDP on the page the picture shows, which changes nothing on the page, so an agent driving the
  same tab is not disturbed; each pick's still is taken as it is picked, since that agent may change the page before
  the set is sent.
  _2026-10-08: the Preview and Desktop views became tabs of Browsers. Both had been a screen of their own for one kind
  of live thing, with a picker standing in for tabs; `/preview` and `/desktop` redirect to their tabs._
- **The browser tab.** `shell/browser-tab/` (its chimes and preferences in `workbench/browser-tab/`) shows the fleet's
  news to a reader who is looking elsewhere. One mark at
  a time, the first that holds: `(2)` for what needs you (the Agents tile's own count), `Offline` when the sandbox is
  not answering (never while the diagnosis sees it alive and busy), `✓` for a turn someone started that finished while you were away (gone when you come back), and a dot
  on the icon while a turn runs. The icon carries every mark; the title carries all but the last. Two opt-in sounds
  (Settings → Notifications), one when something new needs you and one when a turn finishes, ring only while no
  window of the app has the focus, and from one tab at a time. A third, on by default, rings for an alert whether or
  not the app has the focus, and an open alert puts its own title in the tab's (docs/architecture/alerts.md).
  _2026-09-29: work under way stays out of the title. A browser marks a background tab whose title changed (Chrome
  dots a pinned one), so a title that changed at every turn's start and end would flag the tab all day._

  Inside the desktop app, whose window has no tab and spends most of its life in the tray, the same mark goes on the
  app's icon (`desktopBadge.ts`: the tray, the Windows taskbar button, a Linux dock's count), drawn with the tab
  icon's own drawing, and the same news, for the same reader, becomes the system's notifications
  (`desktopSignal.ts`): one per agent that needs you and per turn someone started that finished, a burst of more than
  three as one, the system's sound for the first only and none when a chime rings for it, an ask answered elsewhere
  taken down, and all of them cleared the moment you are back. Both are on by default, with their switches in
  Settings → Notifications, and both are links the app puts up (`app/environments/desktopNotices.ts`), only to an
  app that says it takes them (`notices`). The app also says whether its window is on screen
  (`workbench/window/onScreen.ts`), which WebView2 does not for a window in the tray: without it the page reported its
  reader present all day, and the sandbox held back every push to their phone.
- **Extensions.** `src/extension-host/loader.ts` activates what the daemon lists. First-party extensions are compiled
  in (`builtins.ts`); the rest arrive from the daemon as single-file ESM bundles imported from a Blob URL.
  `hostModules.ts` and `public/ext-shims/` hand every bundle the app's own `vue`, vue-query and
  [extension-ui](../../_shared/extension-ui) instances. Before linking a bundle the loader checks the names it imports
  from extension-api and extension-ui against what those shims export (`bundleLinks.ts`), and an extension asking for
  one the app lacks is shown as incompatible, needing an update, rather than failing with the browser's link error.
  The shims are derived files, written again by the fixers whenever the kit's `names.mjs` or the API's exports move
  (2026-10-20: `Await`, `Section` and `useLoaded` had joined the kit and the API with no shim exporting them, so an
  extension using them would have failed to link).
- **Session replay and events.** A browser whose time zone is in the EEA, the UK or Switzerland is asked first, on a question card in the notification lane (`analytics-consent` in `shell/notifications/notificationSources.ts`), and records nothing until it answers; everywhere else analytics is on unless this browser was switched off. Settings → Data & privacy (`/settings/data`) holds the one switch alongside account export and deletion, away from the default Profile page, and the answer is stored locally (`app/analyticsConsent.ts`). An active sandbox needs loaded settings with `productAnalytics: true` before any event or recording runs. `POSTHOG_UI_HOST` chooses the dashboard host for replay links (default `https://us.posthog.com`), while `POSTHOG_API_HOST` and `POSTHOG_ASSETS_HOST` choose the proxy targets.
  _2026-10-13: the consent popup is gone and the default is on; switching it off still sends no cookieless counts, since off should make no analytics request._
  _2026-10-15: European browsers are asked again, by time zone, before anything is recorded; the rest of the world keeps the 10-13 default. Chosen over asking everyone (it costs the analytics no law asks us to ask for) and over the platform's `cf-ipcountry` (a request before the first screen, and absent on a self-hosted platform)._
  A browser sending Global Privacy Control or Do Not Track (`1`) with nothing stored starts switched off, anywhere, and is not asked; switching analytics on under Settings, Data still holds. The desktop app applies the same time-zone rule to its own events when the workspace has not answered (its README, Product analytics).
  A signed-in person is identified by account id alone, with `internal_account` and the first-touch `utm_*` tags: never their email or name. No event carries the desktop app's install id or launch id, and nothing aliases them to the account, so the app's own events stay with a nameless install. The SDK's scripts load under their own names through `/wire/` (nginx.conf), which keeps requests on this origin and drops its cookies.
  _2026-11-24: identify used to send email and name, and the desktop window aliased the install id into the account and tagged every event with the install and launch ids; the SDK's script names were also prefixed so filename blocker rules missed them. All removed._
- **Which events exist, and what each may carry.** `track` takes only a name listed in `src/app/analyticsEvents/eventRegistry.ts`, with exactly the properties that event's zod schema names: enums, counts, flags, and short codes that cannot hold a space or a slash. A new event, or a new property, is an entry there first, so an unknown name or a wrong shape fails to compile. `src/app/analyticsEvents/validate.ts` checks again at runtime, before an event is queued or sent: it drops an unknown name, an unknown or missing key, a value outside its enum or an over-long string, and any one event past 30 a minute. A development build says what it dropped in the console, even with analytics off. Words go only where a schema spells `text(n)`, scrubbed at the call (`sandbox_setup_failed`'s `problem`). The desktop app's own events go through its own `src/analytics.ts`, which this registry does not cover.
  _2026-11-24: before this, `track` took any name and any properties, and the rule against free text was a comment in `eventPrivacy.ts`._
- **The team's own browsers.** A browser opened once on any address with `?internal=1` (and `?internal=0` to undo
  it) sends `internal: true` on every event, kept in this browser's device storage (`app/analyticsConsent.ts`); inside
  the desktop app a marked install says so itself (the desktop app's README, Product analytics). A query parameter
  rather than a switch under Settings, Data: only the team sets it, and a switch every reader sees would ask them about
  a flag that is not theirs.
- **The team's own accounts.** The platform answers `internal` on the signed-in account (`me.get`, from
  `ADMIN_EMAILS`, `HOSTED_CANARY_EMAIL` and `TELEMETRY_INTERNAL_ACCOUNTS`: the api's `internal-accounts.ts`), and
  `analytics.ts` registers `internal: true` on every event while such an account is signed in, in a browser and in the
  desktop app's windows alike, and sets `internal_account` on the person. Another account signing in on an unmarked
  browser takes the mark off again. Only the account's own answer reaches the page, never the list.
- **Funnel milestones.** Besides the setup events, `analytics.ts` sends `signed_up` (an account made within 30 minutes of being seen, from `User.createdAt`) and `first_turn_completed` (the first agent turn that settled on its own, from `turnClient.ts`), each once per account per browser, and registers the `utm_*` tags the visit arrived with on every event of the tab, reading them as the module loads so a redirect to `/login` cannot drop them. The marketing site hands those tags over in its links (`_site/site/src/lib/visit.ts`).
- **Session replay and events.** `src/app/replayPrivacy.ts` decides what a PostHog recording may hold and
  `src/app/eventPrivacy.ts` does the same for every event, through `before_send`. `analytics.ts` hands both to
  `posthog.init`. In a replay every text node goes through `src/app/replayText.ts`, which keeps wording from an i18n
  catalog (`staticCopy` in `@intentic/ui/i18n`), punctuation, the product's name and a number standing alone, keeps the
  wording of a message with placeholders (`copyTemplates`) while judging each value by its placeholder's name ("3 files
  changed" whole, "Delete report.pdf?" as "Delete ***********?"), stars everything inside `pre` and `code`, and keeps
  the words of what a machine reported inside `[data-replay="diagnostic"]` with its paths, addresses, emails and
  identifiers starred (the setup page's failure list). Everything else turns into asterisks. The code editor, its diff,
  terminals, images and embedded pages are blocked, and canvas, console output, request bodies, network timing and web
  vitals attribution are switched off by name, since the PostHog project's own settings would otherwise decide. In an
  event every address becomes the router's route pattern (`routePatternOf` in `router/routePattern.ts`, for example
  `/workspace/:path*`), keeping only a param whose value is one of the product's own words (`productRouteWords` there: a
  first-party extension's view id or a tile of the rail's own table, a built-in settings section), so `/ext/approvals` is told from `/ext/pipelines` while an
  owner's own extension stays `/ext/:ext/:key?` (2026-12-15; from 2026-09-29 every extension page and settings section
  was one pattern, and which of them anyone used could not be read). The text and attributes of a clicked element pass the same rules, and an exception's message is
  masked while its stack stays. A property the SDK copies off an element's `data-ph-capture-attribute-<name>` is masked
  as that attribute. Decided 2026-09-29 as default-deny because workspace names show all over the app (rail,
  tabs, board, search), not only in the editor and chat, so a list of content views would miss the next one. Widened
  2026-10-04 to sentences around values, numbers and setup diagnostics: replays of a failed onboarding showed a
  screen of asterisks, the error included, and a deny-list of content views was rejected again for the reason above.
  Rejected: a marker on each content view, and one on each piece of chrome. The privacy policy
  (`_site/site-content/src/legal.ts`) states what leaves the browser, so change both together.
- **Where a click was, and which commands are run** (2026-12-15; before, a rail tile was told from a chat's press only by
  its localized label, a press in the side panel carried the page's path, and no command was counted). Every word is the
  product's own, from `src/app/analyticsEvents/productWords.ts`, built from the tables that define them by
  `productWords` in `router/routePattern.ts` and handed in by `main.ts`. The shell's regions and the kit's overlays carry
  `data-area`: `rail`, `bar`, `main`, `side-panel`, `chat`, `terminal`, `palette`, `mobile-menu`, `notifications`, and
  from `_editor/ui` `dialog`, `sheet`, `menu`, `popover`. A rail tile, a More row and the rail's own presses carry
  `data-tile`: the id of the view it opens, or `more`, `new-agent`, `capabilities`. In a replay and a click event alike
  `data-area` is kept only as one of those words and starred otherwise, and `data-tile` only as a place the product
  names, any other (an owner's own view) as `extension`; `analyticsEvents/clickPlace.ts` then stamps the innermost
  region and the tile on the click as `area` and `tile`. A suite holds every `data-area` the editor and the kit write to
  the set. A command a person runs from the palette, a key chord or a file tab's menu is `command_run` with `via`
  (`palette`, `keyboard`, `menu`) and `command`: a declared built-in's id or a first-party extension's, the shell's
  destinations by family (`view.approvals`, `view.settings.data`, `view.extension` for an owner's view, `project.focus`
  for any one project), and `extension` for a command any other extension contributes. `main.ts` hands the count to
  `workbench/commands/useCommands.ts` (`countCommandRuns`); an extension's or an agent's own `executeCommand` is not
  counted. A dashboard breaks clicks down by `properties.area` and `properties.tile`, or matches `elements_chain` for
  `data-area="chat"`, and command use by `properties.command` and `properties.via`.
- **Gotcha.** The dev server must stay on `https://localhost:47145`: CORS, Better Auth and the Google OAuth client
  trust that exact origin. It serves with the local certificate from
  [localhost-https](../../_tools/localhost-https).
- **`/assets/js/env.js` is never a file in the source tree** (2026-12-01, `vite.runtime-config.ts`). The dev server
  bundles `environment.local.ts` for each request, with `$API_URL` as the api it calls, and `vite build` emits
  `environment.deployment.ts` into `dist`. It used to be written into `public/` by `pnpm dev` and committed. It inlines
  the route table and constants it imports, so every change to those left the committed copy stale until some
  checkout's next `pnpm dev` rewrote it, as an uncommitted change no conversation had made.
- **The optimizer's cache is shared and named by its inputs** (2026-10-27, `vite.shared.ts` `sharedCacheConfig`). It
  lives in `/tmp/intentic-vite/<app>-<hash>/node_modules/.vite`, not in the package's own `node_modules/.vite`, keyed by
  the installed lockfile, the config files, the optimizeDeps list and the resolve map. In a sandbox every conversation's
  node_modules is an overlay of its own, and each started on the main tree's stale copy and optimized monaco, mermaid
  and shiki again (118 overlays held 7.9 GB of copies on 2026-10-26); now trees with the same inputs share one
  directory and a changed input names a new one. The first start of a cold key holds a lock until its first commit,
  so a second start waits and reuses it instead of bundling the same packages beside it. The `node_modules/.vite` in
  the path keeps the served URLs reading as dependencies to `loadChunk.ts`, `agentDevTools.ts` and perf's coverage.
  The demo uses the same helper. A key nobody started or kept running for two weeks is removed at the next start, or
  for a day where `/tmp` is tmpfs (a dev PC's WSL distro), since there every stale 67 MB key is held in RAM: the
  owner's PC held eleven, 728 MB, on 2026-11-26. A running server touches its key every hour.
- **`pnpm dev` runs Vite with `MIMALLOC_PURGE_DELAY=0`** (2026-11-26). Most of the dev server's memory is what a cold
  optimizer run (a new cache key: a pull that moved the lockfile, or a cleared `/tmp`) leaves behind in rolldown's
  native allocator, mimalloc: it bundles monaco, mermaid and shiki and frees the memory, but by default mimalloc
  returns freed pages only on a later allocation in the same thread, and rolldown's worker threads go idle, so it is
  never returned. Measured cold on the owner's PC (RSS+swap, a minute after ready, four runs each): 1970-1989 MB,
  about 1200 of it mimalloc, before; 1334-1562 MB, 490-750 mimalloc, after, and a peak of 1500-1670 MB instead of
  about 2000. The cost: the cold optimizer run itself took 1.3-3.5 s longer in two back-to-back pairs (6.2 s to
  7.5 s, 6.6 s to 10.1 s); HMR is unchanged (server 3-25 ms, browser 0.2-0.6 s). A warm start, the usual one, does
  not run the optimizer and settles near 750-790 MB either way. Capping rolldown's tokio pool
  (`ROLLDOWN_WORKER_THREADS=4`: 40 rolldown-worker threads to 20), `MIMALLOC_ARENA_EAGER_COMMIT=0` and leaving the
  shiki grammars out of the prebundle each left it at 1950-2000 MB; dropping `server.warmup` saved 50-70 MB.

## Words

One word per idea on screen and in code. The retired spellings are refused by
[`vocabulary.mjs`](../../_tools/constants/src/vocabulary.mjs).

| Word | Means |
| --- | --- |
| slot | An empty element a mounted surface publishes for a panel to teleport into (`workbench/window/panelSlots.ts`) |
| pin | A Browsers tab that is the reader's own rather than a web page of one of the open windows: an app's preview, the desktop, a window on it (`workbench/browsers/browsersSurface.ts`) |
| docked | A panel living in the main window, as opposed to floating in a window of its own (`floating.ts`) |
| rail tools | The small tiles at the folded rail's foot, over the account: the terminal and Browsers always, a standing state (a public port, a tunnel, a figure near its limit) while it holds, the wake word and an outage in either rail (`shell/rail/tools/`). Not a status bar: there is none since 2026-11-10 |
| board metrics | The geek metrics' three meters in the Agents board's header, whose press opens their readout as a popover (`features/agents/metrics/BoardMetrics.vue`). A phone draws none |
| subagent | Any agent another agent started: in-process by its runtime's own Agent tool, or spawned by the sandbox as a conversation of its own. Drawn one way wherever it shows, on the card of the call that started it (`features/chat/tools/subagentCard.ts`) and in its parent card's tray; how it was started changes only what else it offers, such as its own conversation. Not "child agent" |
| tray | The rows hung under a board card, and under a card in the chat's list (`features/chat/tabs/chatTrays.ts`), for every subagent it started: the ones it spawned, which are conversations of their own, and the ones its runtime ran in-process, from the roster (`models/fleet/subagentRoster.ts`). Open only under the card the reader is on, a card whose subagent is on screen, and every card while a filter is on, folding open and shut with what stands below sliding to make room, on the compositor (`features/agents/board/view/foldMotion.ts`); every other card counts its subagents on itself instead (`parts/fleet/ChildCount.vue`) and keeps only a subagent asking the reader in sight. Open, asks and working ones in sight, stopped ones one row per thing they stopped on, settled ones folded behind a count, those whose work its parent has not taken in kept in sight (`models/fleet/board/childFold.ts`). A subagent never leaves the tray to be landed: its work goes into its parent's checkout, so only one whose parent runs on a runner, whose work the owner lands, keeps a card for it. A row shows its subagent in the chat: a spawned one's own chat, an in-process one's transcript in its parent's column (`models/conversations/panel/subagentView.ts`) |
| quick bar | The tucked chat's pill over the foot of the page, which opens into a scratch pad: the chat's own composer alone, open while the reader is in it (`ChatQuickBar.vue`, `chatPanelLayout.ts` `chatParked`). Open, a header names the chat and its last words and brings the chat out of its bookmark; it draws no transcript, and a card waiting on the reader turns the pill into that way out. Not drawn while the chat is in a window of its own |
| tucked chat | The chat folded into a bookmark halfway down the window's right edge (`shell/side/ChatTucked.vue`, `chatPanelLayout.ts` `chatTucked`): by dragging its edge past half a pane or its header's ». It takes no width, so the page and its bar run to the window's edge. Its composer moves into the quick bar meanwhile; the bookmark, the quick bar's header or a board card's press brings the chat back. What was opened beside, tucked away too, rides in the same bookmark, its tabs' icons over the chat's press (`SideBookmark.vue`); only beside a chat standing open are tucked tabs a strip of icons, between the page and the chat (`sideLayout.ts` `sideTuckedStrip`), so nothing stands as a strip under the desktop app's ✕. With a window of its own, the only way to put the chat out of sight: it has no other home than the right of every page since 2026-11-23, when /chat became a redirect to the Agents board beside it |
| send later | When a message goes, when not now: a time, or once another agent's work lands (`models/conversations/drafts/sendLater.ts`). The send is a split button: its press (and Enter) sends now, its caret opens the menu, hours first (the next twelve whole hours), a day of one's own and another agent's land behind their rows (`ComposerSendLater.vue`); a pick there is the send, booked for then. A booking the words came back with (Edit) or typed at `@send:` shows on the press, which books it again. Booked messages wait in the conversation's queue, each on its own time, drawn as scheduled with its own Change and Send now (`models/conversations/drafts/bookings.ts`) |
| land when done | A conversation's own answer to whether its finished work lands by itself, given in its composer, the one place a conversation sets it (`features/chat/composer/composerLanding.ts`): a row of the composer's More while it follows the sandbox's, a pill on the row once it is its own; a chat not on record yet carries it on its opening message |
| start fresh | A chat going on in a new session from its next message on, the chat, its card and its branch staying (`features/chat/composer/fresh/composerFresh.ts`): a switch on the composer's row, drawn only over a chat whose card says it pays (`freshPays`) and once there are words in the box, off until pressed. Carry on in the Left open line turns it on where the items hold work, not for decisions alone. The message that carries it spends it. Not a fresh session (below), which is a chat of its own |
| quick look | A card a hover raises: a home tile's preview, a bigger picture, an attached file's first lines |
| peek | A tab opened as a look, which closes when the reader moves on unless kept (`Conversation.peek`, the side panel's `peek`), and nothing else. A board card's press opens its chat as one; the board offers no Keep open of its own, being the list of chats |
| side panel | The desktop shell's right-hand column: what the reader opened beside the section the rail put in the main area, one tab each, beside the chat unless the chat is in a window of its own (`shell/side/`). Not the Workspace's second editor pane, which is its companion pane |
| side view | What one side panel tab shows for one input: the core's file and Browsers, or an extension's (`workbench/side/sideViews.ts`) |
| page | A self-contained HTML document the agent showed in a chat (`show_page`), or asked the reader to answer on (`ask_page`), drawn inline in a sealed frame in the chat's own theme (`features/chat/transcript/pages/`). Its scripts run, with no network and no reach into the app, apart from the video and audio files it named on disk, which its players stream from the sandbox under a ticket minted for that one page (`pageDocument.ts`); what it asks of the app (its height, a link, words for the composer, an answer) goes over the MCP Apps bridge (`pageBridge.ts`) and is acted on only after the reader's own press, and a scroll its own script asks for (`scrollIntoView`, `focus`) moves only what is inside the page until then (`CONTAINED_SCROLL` in the contract's `text/pages.ts`). A connected MCP server's app is drawn the same way. Not "artifact", not "widget" |
| review card | A code review's findings, drawn inline where the agent reported them, the same card whichever harness reviewed (`features/chat/transcript/review/`): one row per finding with its place a press away, and Fix, which writes the ask into the composer, or, in a fresh session, into the composer of the conversation whose work it reviewed. Asked for from the composer (`/code-review`, `/review`) |
| fresh session | A new chat on an agent's work without its conversation, for a code review, a test or the reader's own ask (`models/fleet/freshSession.ts`): started from the card's and the session's menus or the card's **Start one**, its strip over the composer (`ChatFreshDraft.vue`) and its transcript's top line (`ChatFreshLine.vue`). It hangs under the origin's card with a kind tag (`childLook.ts`), and the origin's card carries one marker per kind of check that ran on its work, in words (`parts/fleet/WorkAssurance.vue`, `freshSession.checksOf`); the kinds are one table (`freshKinds.ts`) |
| cover | One file name read in every folder (README.md, package.json): the explorer tree lists folders alone and marks those holding it, and the home shows the current folder's copy in place of its tiles (`features/workspace/home/homeCover.ts`); on screen, "Show README.md in every folder" |
| gallery | The home drawing a folder's pictures and videos as themselves, in justified rows: each keeps its proportions, every row but the last fills the pane, and the name stays under each (`features/workspace/home/gallery/homeGallery.ts`). A selected picture wears a ring round the picture itself, not a card round picture and name; a caption too narrow for its name gives up the start every name in the group shares first, then is cut in its middle, and a video's says no extension, its play badge saying what it is. The folders above it are the home's one-line chips (`HomeChip.vue`), as in every folder: there a folder or a file with nothing inside to show is a chip, a file read from its start is a card with a miniature of that start (`HomeCard.vue`), and a picture shows itself. On by itself where two of every three files are pictures or videos, and the reader's to switch per folder on the home's bar, beside a size slider (`galleryChoice.ts`). Rows are laid out from each file's box read off its header by the daemon (`workspace.dimensions`), and a video shows a frame the daemon cut with ffmpeg rather than its first, so a film opening on a fade is not a white card |

Over the box stand at most one strip at a time (`features/chat/composer/strips/composerStrips.ts`): an armed edit, a
`/` command's answer, the dock, whether the chat can send, a fresh session's draft, the queue, a machine with room, the
extensions' status, in that order, the most pressing alone against the box and the rest behind a quiet "2 more" over it
that opens them above it. It is the composer row's own rule carried up: a control left at its default waits in More
(`composerMore.ts`), which holds who reads a new chat too, its pill on the row only once pressed away from the house's
start. A full board card says one notice at a time by the same rule (`features/agents/board/cards/face/cardNotice.ts`).

Everything there is to press over the composer stands in one dock (`features/chat/panel/dock/`): a line each
(`ChatDockRow`), whoever draws it, each a soft tile a hair apart with no stroke anywhere. A line is its glyph in the colour of whose move it is (accent while the agent waits on
the reader, green done, amber a wall), what it is and its few words, a detail under them, and its presses at the end of
the line, the bright one last; on a narrow pane the presses go under the words and share out the width. In order: what
the chat's work needs next (a request to read it, its way back from the archive, its land, its commit and push), a
stopped turn's way on or out, what the turn left running, and last, against the composer, everything the chat waits on
a person for (`features/chat/panel/asks/`), a line each in the order asked: cards the turn is parked on, needs it went on
without, its children's permissions. An ask's tile takes a warm wash of the accent, and while any wait only an ask lights its
press. A card answered in place folds to its line and opens to its whole card where the line stood, the same word and
title at its head (`CARD_TITLE_PRESS`) and its fold at the end (`CARD_HEADER_TAIL`), while the transcript keeps a
one-line stub where it was asked and the settled card once it is answered; a line's title goes to where it was asked.
A plan and a page keep their body in the transcript; the dock carries the plan's answers on its line. Every card's
answers stand at the end of their row, the bright one last, in the dock and up the transcript alike (`ChatCard`). With
text or files staged, **Approve with notes**
sends those instructions together with the approval, so execution receives them at the gate. **Keep planning** sends
revision feedback. Interrupted tool cards stop spinning and show “interrupted”; a summary hand-off that falls back
shows its failure reason.

## Layout

The directories under `src/` are layered, lowest first, and a value import may only reach its own layer or a lower
one ([layers.json](layers.json), checked by `editor-boundaries` and drawn by the Dependencies view). Where a lower
layer needs something only a higher one knows (the built-in views, the account, the transcript mirror), the higher side
registers or hands it in at startup (`main.ts`). The router is one: the route table installs it into
`workbench/navigation/navigation.ts` where it creates it, and everything below composition navigates and reads the
route through `navigation()` rather than importing `router/index.ts`. Inside each unit `subunits` lists (`features/chat`, `features/sandbox`,
`features/workspace`, `features/agents`), each immediate subdirectory and the unit's root files are subunits, and a new
value import closing a cycle between two of them fails too (standing ones: `_tools/checks/baselines/editor-subunits.json`).

<!-- >>> generated from layers.json: edit it there, then run node _tools/checks/layer-tables.mjs --fix -->
| Layer | Holds | Directories |
| --- | --- | --- |
| foundation | the app's own plumbing and generic helpers: the API client, query keys, markdown, environments, analytics | `lib/` `app/` `skins/` `styles/` `assets/` `design-system/` |
| client | the editor's clients of what it talks to: the platform account and the sandbox daemon's session, endpoint, RPC and queries | `client/` |
| components | UI parts shared by several features that know no feature | `components/` |
| workbench | the services and registries features are written against, one unit per workbench/&lt;x> | `workbench/` |
| models | domain state and projections several features read: daemon query stores, pure derivations and their words; renders nothing and knows no feature, one unit per models/&lt;x> | `models/` |
| parts | Vue parts that draw one model several features show and know no feature: a provider's logo, an agent's seal, a secret's field; one unit per parts/&lt;x> | `parts/` |
| features | one directory per product area; a feature may use another, but no two may form a cycle | `features/` |
| composition | what puts the features on screen: the shell, the router, built-in views, the extension host, local windows | `core-views/` `extension-host/` `shell/` `local/` `router/` `testing/` |
<!-- <<< end of generated layers.json -->

`models/<topic>/` holds what features read across one another without rendering it: an agent's standing and the
words for it (`models/agent-status/`), the capability, sandbox, extension and terminal query stores, the provider
accounts and catalog (`models/providers/`), the chat store and its conversations (`models/conversations/`: `useChat`,
its tabs, sessions, turns and transcripts), the fleet store (`models/fleet/`: `useAgents` and the board's helpers), the
working tree's changes and history (`models/changes/`), voice input and the wake word (`models/voice/`), the
workspace's shared helpers (`models/workspace/`), and the browsers, hosted-plan, preview and needs projections. Units
import one way: conversations below fleet below changes. `parts/<topic>/` holds the Vue that draws one of those models
for several features (a provider's logo, an agent's seal and its count of subagents, a secret's field, the notice that
a sandbox is older), and `components/` the parts that read no model at all (a decision button, a command block). Route helpers live in `lib/routes/`; the whole-app looks are described in [skins](src/skins/README.md) and the first-run
flow in [setup](src/features/setup/README.md). `components/` holds app-specific parts; parts shared beyond the app go to
[ui](../ui). `local/` is the desktop app's window on a folder or document of this computer, and `testing/` holds the
suites' fakes (daemon client, router, workers).

## Model browsing

The model picker's disconnected providers read the platform's public browsing catalog, cached per platform in the
browser (`models/providers/browsingCatalog.ts`). Only successful upstream discovery supplies its verification time;
after a week without verification, the provider offers connection without model versions. Connected providers use
the sandbox's account catalogs. Browsing refreshes never rewrite a conversation's model or its saved preferences.

## Usage

`/sandbox/usage`, Records' third page, shows average and median API-equivalent cost per session under the current date, provider and agent
filters. A session is one agent conversation; its rows are summed before calculating either statistic, and main-tree
usage without a conversation ID is excluded. Sessions with unpriced turns remain included, with both figures marked
as lower bounds. An empty selection shows no average or median.

The organisation console (`features/organisations/`) edits central access profiles and the ceiling alongside section locks and pins. They share one policy draft and its edition check. Members see the policy read-only. Optional lists distinguish no limit from an empty list that allows none.

## Key files

- [src/main.ts](src/main.ts) — boot order: self-heal, appearance, i18n, then mount with router, vue-query and `@intentic/ui`.
- [src/router/index.ts](src/router/index.ts) — every route and the guards that gate the shell.
- [src/client/sandbox/sandboxRpc.ts](src/client/sandbox/sandboxRpc.ts) — the typed daemon client every contract call goes through.
- [src/lib/useApi.ts](src/lib/useApi.ts) — the typed platform api client.
- [src/extension-host/loader.ts](src/extension-host/loader.ts) — lists, gates and activates extensions.
- [src/shell/WorkspaceShell.vue](src/shell/WorkspaceShell.vue) — the persistent shell, split by form factor.

## Commands

```sh
pnpm --filter @intentic/web dev        # API_URL defaults to https://localhost:6480
pnpm --filter @intentic/web test
pnpm --filter @intentic/web typecheck
```

## Master view

`/home` is the first screen (since 2026-10-25): every sandbox at once, where sandboxes are made and from which each is
entered. It keeps the shared shell and shows the person's assistant (their home conversation, called "Your assistant" on
screen so it is never confused with the Home page) for the selected sandbox. The desktop rail lists
connected sandboxes with personal attention counts; on phones, where the first screen is the board of the sandbox open
last, the list (reached from the Menu page's mark) opens each sandbox’s chat at `/home/:sandbox`.
Home draws **no top bar** over the chat, by decision: the chat is the page. Single clicks on a tile switch
sandboxes; double clicks and Enter go inside, to the screen that sandbox was last left on or its agents board
(`models/sandbox/sandboxScreen.ts` `sandboxEntryPath`), never the phone's Menu page, which a sandbox is left from
(`isScreen`; _2026-11-21: kept as the screen, "Open" under Home's chat went to the Menu and its back arrow to the chat_); on a phone an edge swipe leads from a sandbox's chat back to
the list. Inside a sandbox, Home has **no rail tile** either, also by decision: the way back out is the quiet mark on
the sandbox switcher's Sandboxes header (on a phone, the Menu page's), and `Mod+Alt+H`. The master view's own rail is
`shell/rail/MasterRail.vue`. Going in is never `/`: that is Home itself
(`lib/routes/firstScreens.ts`). `features/home/` draws the surface; `models/home/` holds attention polling, the pure work
ledger projection and which sandbox's home is on screen (`homeShownFor`, which a new sandbox's first start waits on).
Home has no `SandboxGate` in front of it, so `HomeChat.vue` stands the gates it needs itself: connecting and warming, the
too-old page below the supported floor, and for a sandbox from before home conversations (its hello lists no
`agents.home`) the update notice with a press that goes inside, rather than a failure whose retry could never succeed.
**A new sandbox is made on Home, in a tile of its own** (2026-10-26, `features/home/newSandbox/`): every "Add sandbox" on
a desktop (the rail's +, the first run's Create, the switcher inside a sandbox, the palette, the desktop app's folder
window) opens `/home?add=sandbox`, which puts a dialog over Home asking for a name, who handles the code (the sandbox's
mode, hands-off or hands-on, `parts/sandbox/ModeChoice.vue`) and where it runs. An account's first cloud sandbox, asked
for by the site's "Start in your browser", skips the dialog and shows its run at once (`features/setup/add/firstCloud.ts`).
Create closes it
and leaves the reader on the chat they were in (a first sandbox, with no chat to go back to, on its run instead), with a
tile at the end of the rail filling a bar along its foot as the run counts itself (`newSandboxGauge.ts`: the app's
percent, a connected machine's steps, a machine of ours' steps, whichever way it runs), or a warning mark when the run
waits on the reader or stopped. Pressing the tile shows the run in the chat's place (the app's install, a connected
machine's steps, a machine of ours starting, the first start), headed by where it runs, the step of how many, the time
left and the percent; any other tile can be pressed meanwhile: the run is held above Home (`NewSandboxHost.vue`,
mounted by `WorkspaceShell.vue`), so it carries on. **Inside another sandbox it stays in sight** (2026-11-22): the
sandbox rail leads its processes group with the same tile (`shell/rail/RailProcesses.vue`), the cluster under the
switcher counts the sandbox being made as one of the others, ringed while it runs and pointed when it asks something
or stopped (`models/home/otherSandboxes.ts`), so a reader with one sandbox and a second on its way still has the way
back to all sandboxes, and the notification lane says so while the run waits on them or stopped. A reader watching
lands on the new sandbox's home conversation once it is up; one who went elsewhere is not moved: its tile and its
circle are marked ready, and a receipt says it is ready with the press that opens it. A press the platform refuses
stays in the dialog with the reason. Picked to run on
this computer, the desktop app runs the install out of sight (`intentic://setup?…&stay=1`, the app's `hand_over`)
instead of swapping its window over to This device, and keeps it there when the run waits on the reader or stops: the
tile wears the mark, and the run's page answers what it asks (the go-ahead, a restart, a sign-out, a retry) in place,
by `intentic://process-act`; only an app from before that opens its card on the reader's press. The dialog's "More
ways" are in the same form, never another page: a command for a server (the reader's own Cloudflare zone riding it if
they like), or the address of a sandbox already running, probed before anything is made. A setup of the reader's own left
unfinished is finished the same way, from the first run's "Finish setting up" or any other: `/home?add=sandbox&finish=<id>`
puts up its tile and its run's page with no dialog, on the row it has: a machine of ours already on it waited on, the
app's run on this computer, or its command shown again. `machine=hosted` (and `tier=`) picks a machine of ours; the old
`/setup` address and the cloud entry `/start/hosted` land on these (`router/setupRoutes.ts`, `router/hostedEntry.ts`;
`features/setup/README.md`). A sign-in asked for on the way keeps everything the ask named (`models/sandbox/addSandbox.ts`
`homeAskPath`). A phone (no rail) and a guest of a box (no Home) keep the Add sandbox dialog (`models/sandbox/addSandbox.ts`).
**Home shows a sandbox's own view in place** (2026-10-25, `lib/routes/homeDetour.ts`): a navigation from Home to a view
it lists (Sandbox ▸ Models, today) stays on Home as `/home[/:sandbox]?show=<view>`, drawn where the chat was
(`HomeDetour.vue`) under a labelled "Back to chat"; Esc and the browser's Back return too. The chat stays mounted,
hidden, so its draft survives the trip. One router guard covers every door to the view, so no link needs to know it
was pressed on Home; a tile's double-click and the desktop opener enter the sandbox for real (`goInside`). A dialog was
the rejected alternative: a sign-in is a trip to another tab and back, which an address survives and a dialog does not.
**One view, the rail folded or unrolled** (2026-11-09). Home's frame is no second screen: it is the same shell with the
sandboxes unrolled along the rail and one sandbox's sections put away in the bookmark at its foot
(`shell/rail/MasterRail.vue`, `HomeSectionPicker.vue`); folded, the rail wears that sandbox's sections and the other
sandboxes sit under its switcher (`OtherSandboxes.vue`): a tile each, with the add tile after them, while there are at
most three other places (This computer counted, in the desktop app; `models/home/otherSandboxes.ts` `SPREAD_UP_TO`), and
the cluster of circles past that. The address still says which
(`/home/<sandbox>/<page>` unrolled, `/s/<sandbox>/<page>` folded; `models/home/masterRail.ts`), so Back, a reload and a
shared link keep the rail as it was. Three rules hold it together (`models/sandbox/sandboxScreen.ts`):
- **Unrolling and folding keep the page.** "All sandboxes" (the cluster, `Mod+Alt+H`) goes to the same page in the other
  frame (`unrolledPath`, `foldedPath`), and the page's component is the same instance before and after. Folding is a
  press on the selected sandbox's tile, a double-click or Enter on any tile, the tile menu's Open, or the shortcut
  again. Home's own page is no page of a sandbox, so folding from it opens the sandbox where it was last left.
- **A press on another sandbox's tile shows the same view of that one** (`sameViewPath`): the section the page belongs
  to (`lib/routes/homeSection.ts` `sectionOfPage`), on the screen that sandbox was last left on in it. Around Home's own
  chat or an account page it opens where Home opens: the view last picked in the bookmark, else the assistant.
- **Nothing beside the rail depends on the rail** (`sandboxBeside`): the side column and the chat in it are the same
  folded and unrolled. Until this date the unrolled rail hid the status bar (gone since 2026-11-10) and
  docked the chat to the side whatever the reader kept. The rail's own tools are a sandbox's, so unrolled they are in
  the bookmark with its sections.

The bookmark lists the assistant, every section the folded rail offers on it or behind More, and Connections, each with the badge its tile wears, and marks the view on screen. A pick shows that view and is kept on
this device as what Home's bare address opens on. The change of rail is played rather than swapped
(`shell/rail/railMorph.ts`, the plan in `railFlights.ts`): each sandbox flies between the switcher or its circle in the
cluster and its tile, and each section tile between its place and the bookmark. Parts name themselves with
`data-rail-key`, `data-rail-into` and `data-rail-holds`; the flights are copies in a layer over the rail, moved by
`transform` and `opacity` alone, and nothing plays with motion off. A corner of the page was the rejected place for
the bookmark: every section has its own header there, and only the rail is the same in every view.
With no model connected, the chat's one press is the notice's "Connect a model" (or "Connect Claude" for a provider
somebody picked), Send is disabled and its Enter shakes that press, and the composer's pill says "No model" rather
than offering a second door (`features/chat/accounts/ChatAccountPanel.vue`).
The shared composer offers model selection to non-guest members in either audience mode. Effort appears when the
selected model and runtime support it, and stays hidden under Auto.
Home and personal settings need only a signed-in account: an unfinished, offline or incompatible sandbox never gates
them or redirects them to setup, including a direct visit to `/settings`.
In the desktop app, This computer is the first tile of the unrolled rail in both windows and Alt+0 in the workspace, a
place like the sandboxes beside it (not the account menu, since 2026-11-10), and its own window's rail behaves as a
sandbox's does; the Home rail holds the sandboxes, Add and the processes under way (below; 2026-10-26). Computer tools stay
available without becoming a primary destination during onboarding. Before the first sandbox, Home is the first run (`HomeNoSandbox.vue`): what a sandbox
is, three steps, and Create, which opens the new sandbox's dialog and then its tile and run in its place; a setup of the reader's own that never
finished is offered first, and signed out it also offers sign-in, at the rail's foot too. The rail's + wears a beacon.

A **home-only** member (Access ▸ People, Agents: Home only) reaches nothing else: the shell fence
(`lib/routes/guestPaths.ts` `homeOnlyAllowedPath`) keeps them on `/home`, the sessions their home started, their own
settings, their access card and the rules of the phone they carry (`page.phones`), and the rail and command palette
offer no chat or board. The access panel's "Lands its work" switch decides both whether their home lands by itself and
whether they may press Land on it. `useTier` `canLandHome` reads that answer from `/members/self`, and the home view
shows the Land press on held work only to whoever has it. Anyone else sees a line saying the work waits for a maintainer.

## Processes under way: one rail group, both faces

**Nobody is moved out of the view they are in** (2026-10-26). A sign-in, this PC's own setup, a sandbox's setup, a
folder's, a Docker start, a recreate, a fix, a sync and Repair each run where the reader is. On Home they are tiles of
the rail's temporary group and a page in the chat's place. On This computer they are the same tiles on its rail and the
same page in its shell. Only a press that names a destination changes the face or the route: "Open <sandbox>", the
tray's rows, "This computer", or a notification's click. _(Before, a setup that waited on the reader, a sign-in coming
back, a launch with a parked setup or a sleeping engine, and a folder whose sandbox was ready each swapped the desktop
app's window to another face, or sent the workspace to `/setup`.)_

- **One list.** The desktop app keeps one list of its processes (its `processes.rs`) and tells both faces
  (`app/environments/processes/processReport.ts`):
  - the workspace by the `intentic-processes` event, after the page's `intentic://process?hello=1`;
  - a local window by its host (`localHost().processes`, `app/environments/processes/localProcessHost.ts`).

  A report carries ids and the owner's own text only (a name, "Step 4 of 10", a requirement's label), and the page
  words the rest (`models/processes/processWords.ts`). Runs only the workspace holds (a machine of ours or a connected
  machine started from Home) are told to the app by `intentic://process?report=…`, with their percent (in fives), step
  and time left, so This computer draws them with a bar too (`features/home/homeProcesses.ts`).
- **The rail group.** `parts/processes/ProcessTiles.vue` is drawn by Home's rail and the sandbox rail
  (`shell/rail/RailProcesses.vue`) and by This computer's rail (`local/LocalShell.vue`).
  - `models/processes/processTiles.ts` decides the tiles and their marks: spinning while a run works, a warning while it
    waits on the reader, danger when it failed, a check when it is done; a run the reader stopped goes at once.
  - The sandbox Home is making keeps its own tile among the sandboxes on Home's rail, and heads this group on a
    sandbox's rail. This folder's own way to a sandbox and Repair keep theirs on This computer.
- **The page.** `parts/processes/ProcessPage.vue` is the same page in both faces, headed as Home's new sandbox is: the
  run's face and name with its percent, and one line under them of where it is (its step of how many, what it does,
  the time left) or what it waits for, in that state's tone. A run that finished well is drawn as an arrival instead:
  what it made, large, with a check landing on it, a sentence of fact ("shop is ready", `processDoneTitle`), where it
  runs and the step left, and its Open first. The app drops a finished run from its list a moment later, so the page
  keeps the last report it heard of a finished run; one it never saw end says nothing runs there and offers Close:
  - On Home it is `/home?process=<id>` (`features/home/HomeProcess.vue`, in `MasterHomeView`), where "Open" selects the
    sandbox in place.
  - On This computer it is `/process/:id` (`local/process/LocalProcess.vue`), where "Open" is the press that takes the
    window to the workspace.

  A run's answers go back to whoever runs it (`models/processes/faceProcesses.ts`): the app by
  `intentic://process-act` or its host, or the page that holds it. An app from before the list
  (`__INTENTIC_DESKTOP__.processes` unset) hears none of this, and its card on This computer stays the place to answer.
- **A new sandbox from This computer** (`/sandbox-new`, `local/newSandbox/LocalNewSandbox.vue`): Devices' "Set one up"
  and the switcher's "Add a sandbox" make it in that window (`localHost().newSandbox`), on this computer or a machine of
  ours, rather than in the workspace. Its row has no `lastSeenAt` until it reports in, so no rail draws it until then:
  the run's end (done, or put away by the app once done; `processTiles.ts` `sandboxesMade`) asks the account's list again
  in both faces (`switcherPlace.ts` `relistFromFolder`, `RailProcesses.vue`), and its tile comes without a reload.
- **Sign-in begun on This computer** is redeemed by the app in the workspace's page, out of sight. That page stays on the
  view it shows and tells the app it is done (`tellSignedInOnThisComputer`); nobody is put back on a folder.
- **A folder whose sandbox is in, or already has one,** offers "Open" and opens nothing by itself
  (`local/useLocalProject.ts`).

## Local shell: Repair

`/repair` (`local/repair/LocalRepair.vue`) is the Repair view in the desktop app's local shell (no rail tile). Copy: `local.repair.*` in `src/app/i18n/locales/en.json`.

The sandbox Disk card (`overview/storage/SandboxStorageCard.vue`, redrawn 2026-12-23) leads with what is free, then draws
the disk to scale (`DiskMap.vue`, figures in `diskMap.ts`): the whole volume as a bar, the sandbox's stretch in three
colours (caches and leftovers, the reader's own work, the sandbox's system) and every other program's files in grey; under
it a treemap of the sandbox's share, each kind of space one region, tiles as big as what they hold, with a kind's
categories under three hundredths folded into one tile of that region. The accent marks only what can be freed now: a
tile is filled from its foot by that share of itself, and the clean-up row's figure is those fills added up. Every
category has one glyph (`storageCategories.ts STORAGE_GLYPH`), drawn on its tile, its page and its line of the clean-up
list; what a tile has room to say is `diskTileText.ts`. A tile opens its page in the side panel (`StoragePage.vue` through
`shell/side/SideStorage.vue`; a sheet on a phone): why the space is held, its largest parts, and its clean, which asks
first where the daemon says cleaning costs something. The clean-up row (`DiskReclaim.vue`) lists every category cleanable
now in one checklist, the safe ones ticked, and cleans the ticked ones in one run before measuring again; its button is
lit once the disk is nearly full.
The card warns when the history volume falls below its checkout floor, separately from the workspace volume. It also
names repositories whose full checkout costs at least 1 GiB and links to Roles → Runs on → Carries. The same cost
appears beside those repositories in a role's selection controls.
The Conversation checkouts page lists every conversation's checkout from the last scan
(`overview/storage/StorageCheckouts.vue`, 2026-11-03): largest first, with its standing, its parts, and the presses the
daemon allows it now (free its build output, free the checkout, move a leftover nobody owns to the trash, or free every
landed one at once). A press writes the row's new standing into the report (`checkoutsView.ts afterPress`) instead of
scanning again, since a scan reads every file. A board card marks a checkout of 1 GiB or more with its size, linking to
the card (`CardDiskUse.vue`), one of the card's notices: behind a failure, work taken out of the tree or work that
went where nobody lands it, it waits in the card's "more" (`cardNotice.ts`).
