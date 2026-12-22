# extension-api

The versioned public API an intentic extension compiles against: `IntenticApi` for its browser half, `ExtensionServerApi` for its backend half, and the helpers both halves share.

```mermaid
flowchart LR
    web["Editor<br/>extension host"] -- "activate(api, context)" --> view["Extension bundle<br/>views · commands"]
    backend["Daemon<br/>backend host"] -- "activateServer(api)" --> server["Server bundle<br/>routes under /x/id"]
    sdk(["extension-api<br/>types · helpers"]) -.-> view
    sdk -.-> server
    loader["Daemon loader"] -- "engines.intentic<br/>vs extensionApiVersion" --> sdk
```

- There is no ambient global. The host hands `IntenticApi` to `activate(api, context)`, and everything registered
  returns a `Disposable`. A manifest's `server` bundle gets `ExtensionServerApi` in a Node process shared by every
  enabled extension, and reaches daemon routes only as far as `permissions.daemon` allows. The browser half reaches
  its own backend through `api.backend`, by a path relative to its namespace, never by spelling `/x/<id>`.
- Since 2.80.0, `await api.terminal.openDevice({ device, container, title })` opens and focuses a tab in the editor's
  terminal panel. Pass the device card id as `device`, the same id used to list its compose stacks. Omit `container`
  for the computer's own shell, or name a running Docker container to open bash or sh inside it. The optional `title`
  defaults to the container name or the device id. The person needs Full access and the computer must allow remote
  terminals. The promise rejects with the sandbox's reason for a refusal. The host keeps the session and its token.
- The backend api is one shape wherever an extension's Node code runs. `./runtime` builds it: `createServerApi` for the
  daemon's backend host, and `connectExtensionProcess` for a declared process, which gets the same api less the
  slots only the host serves (`ExtensionProcessApi`: no `routes`, `tools`, `approvals`, `automations`, `problems`, nor the
  turn's `browser`, `ownerBrowser` and `jobs`). Besides the daemon it carries the
  extension's own `stateDir` and `cacheDir` (keyed by its identity, made before its code runs, deleted with it),
  `document` (a JSON file there, evolved by the same `conversions` as `sandboxDocument`), `settings` (its own values,
  secrets included, and `onDidChange`) and `workspace` (file, ref and repository changes). Settings and events ride two
  routes every extension token reaches without declaring them. `./runtime` also exports the backend's types, so a
  gateway's program never loads the browser half's, which name Vue's.
- `activateServer` may hand back `{ deactivate, health }`. With a `deactivate`, a change to that extension alone (a
  rebuild, an update, dev mode) reloads it in the running host and every other backend keeps running; without one, the
  host restarts. Stopping the host deactivates every backend first. `health` answers `ok`, `starting`, `degraded` or
  `failed` with a sentence, read on the host's sweep and shown on the extension's row; a failed one after an update
  counts as a failed update. Both run under the host's deadlines.
- `./testing` holds `fakeExtensionApi`: the real backend api on a fake daemon that judges every call by the reach rule
  the daemon's grant applies (extension-manifest's `extensionRouteReach`), answers the extension's own settings and
  event stream, and hands the rest to the test. A backend's activation, routes, tools, health and deactivate run as the
  host runs them, and so do its holds (`holds`), its commands (`exec`, answered by the test's `exec`, kept in `execs`),
  its fire handlers (`fire`), the caller a request carries (`route(path, init, { caller })`) and its public routes
  (`publicRoute`), each refused undeclared as the daemon refuses it.
- `./testing` also exports `projectedOutsideSubset(tools)`: what a turn on a local model could not be listed of those
  tools, one line per finding. A local model's server reads a subset of JSON Schema, and the daemon lists every tool
  to such a turn in it. A suite that asserts the answer is empty for `await extension.tools()` keeps each tool's
  parameters named and typed for those models.
- An extension gives the agent tools one way: `contributes.tools`, served by `api.tools.serve((card) => [...])` in
  the backend. The host owns the MCP transport, each call's deadline and the card lookup, and hands the card's
  settings with every call; the daemon mounts the server into every turn on every runtime. Each tool may declare its
  `effect` (`read`, `write` or `destructive`, the `ToolEffect` words the daemon's own tools use), which the host lists
  as MCP annotations with both hints spelled out; a tool that declares none is listed without them, and Claude Code
  runs it alone as a destructive write. A plugin's `.mcp.json` is
  deprecated, and a cli card's `mcp` is kept one release as an alias.
- A backend may carry out approved actions itself: `api.approvals.perform(handler)`. An approvals-queue action whose
  `performer` names the extension reaches the handler from the daemon's approvals executor alone, through a host door no
  `/x` route reaches, after the daemon matched a person's recorded yes against the item and spent it. The handler gets
  the pinned digest, the details as approved, who approved and when, and the daemon's action rules; it answers `done`,
  `refused` (nothing went out) or `uncertain` (it may have), and holds its credentials itself.
  `api.approvals.publish(handler)` is the same door for a post (2026-11-26, 2.54.0): a post whose `platform` names a card
  of the extension declaring `channel.publish`, with a target its pattern matches and no attachments, reaches the
  handler as `ApprovedPost` (its words, title and target exactly as approved, the yes and the action rules), in place of
  an agent turn driving the logged-in browser. `fakeExtensionApi`'s `publish(post)` hands one over as the daemon does.
  (2026-11-28, 2.60.0) An action filed with `cosign: "offered"` or `"required"` may be approved with the person's
  passkey: the handler then gets `ApprovedAction.cosign`, their WebAuthn assertion over the sandbox's id, the item and
  its digest, which `verifyPasskeyCosign` (`@intentic/sandbox-contract/s2s`) checks without the sandbox. The item is a
  workspace file a turn can rewrite, so a performer that filed it `required` checks the co-signature is there itself.
- A card states what the core used to keep in tables keyed by provider name (2026-11-26, 2.54.0): `channel.messageLimit`
  (the approvals inbox counts a post against it; a gateway reads its own with connector-runtime's
  `declaredMessageLimit`), `channel.publish` and `channel.posting` (what a publishing turn reads about the platform),
  `processors` (where it sends people's data, for the Data protection page) and, on a cli card, `status: { from:
  "listener" }` (its status is its listener's report, with where a pairing code is typed). A public route may require a
  Cloudflare Turnstile token (`turnstile.secret`, verified by the daemon; `PublicRouteVerification.turnstile`), let an
  automation that opts in admit an unlisted browser with its key (`keyFromBrowsers`), or, GET-only, count no day
  (`dailyMax: "none"`). A listener message may name the one automation that hears it (`automationId`), and a streamed
  dispatch names a held wake and the conversation it will run in (`heldWake`).
- Four calls let a backend do what only the daemon's own engines could (2026-11-26, 2.50.0), each a power the manifest
  declares under `permissions`, refused by the runtime before anything is sent and by the daemon when asked:
  `api.events.onRunSettled` hears a run end in a conversation the extension itself started through POST /agent with
  its own token (`events: ["run"]`), and `api.events.onActivity` whether any agent turn runs (`events: ["activity"]`),
  over the same stream as `api.workspace`; `api.work.hold(label)` keeps the sandbox awake and an update or restart
  waiting until it is disposed or the backend dies (`work: true`); `api.exec(argv, { class })` runs one command under a
  workload class, admitted by the memory budget and, for `toolchain`, queued with every agent's builds (`exec`); and
  `api.automations.onFire(name, handler)` (backend only) is woken by an automation whose target is
  `{ kind: "extension", extension, handler }`, which only the extension itself saves (`fires`). A fire the backend
  could not take is kept and handed over once it is back, `coalesced` counting the fires it stands for, with the same
  `id` on every try. A process gets the first three, its declarations read from `INTENTIC_EXTENSION_DECLARED`.
- A backend checks the watch kinds its manifest declares (`contributes.watchKinds`, 2026-11-26, 2.51.0):
  `api.checks.serve(kind, handler)` answers one `WatchCheck` (the source's parameters, what the last pass saw, and the
  credential-gateway addresses of the extension's own cards the kind names, never a credential) with
  `{ pass: true, output }` or `{ pass: false, detail }`. The daemon's automations engine alone reaches it, through a
  host door no `/x` route reaches; serving an undeclared kind throws. `fakeExtensionApi(...).check(kind, check)` hands
  one over as the engine does. A process serves none.
- A backend brings programs with a window to the core Apps view (`contributes.appSources`, 2026-12-21, 2.88.0):
  `api.apps.serve(handlers)` answers the view's read with the extension's listings, how each would run on the sandbox
  and on each of the owner's computers (its fits), what it installed and its jobs, and takes every press on what it
  offered: install, install from a file of a type it declares, open, remove, cancel, and optionally `lift`, `fix` and
  `stop` (2026-12-22; pressed only on an app the state lists as `stoppable`, and never by a daemon from before it).
  The daemon merges the answer with its own Linux apps and the owner's computers into GET /apps
  (`@intentic/sandbox-contract/schemas/native-apps`), reaching the backend alone through a host door. A throw is the
  press refused, its message what the owner reads. `api.apps` is absent on an older host, so feature-detect it;
  `fakeExtensionApi(...).apps(request)` hands one request over as the door does (`answerAppsRequest`). A process
  serves none.
- A backend puts an agent on a problem it found, and follows it (2026-12-21, 2.92.0): `api.problems.source({ job, owed })`
  ([problems.ts](src/problems.ts)) hands back a desk, one source for each job of the extension's own. The extension says what the problem is (an id derived from it, which
  its first attempt's conversation wears, a title, a brief, a nudge, whose words from outside it carries); the sandbox owns
  the rest. `desk.start(problem, { as, mode, pick, sendAt })` opens, continues or leaves alone the attempt at it, as
  whoever pressed (`as`, from `api.caller(request)`), and answers `started`, `busy` or `refused` in the sandbox's words; it
  needs `POST /agent` in `permissions.daemon` and none of the routes a plan of one's own would. `owed()` answers the
  problems an agent may start on without a press, asked for after `desk.owedChanged()`: the sandbox starts the newest, once
  per problem, only while the job is on a rung of the model ladder, three agents at a time and twelve starts a day over
  every source together. A source that names no `owed` starts what it starts by its own policy, and reads the owner's
  switch itself (`jobOnLadder`, `@intentic/sandbox-contract/state/fixes/job-on-ladder`, over `GET /settings/model-roles`), as
  main's CI repair does. `desk.wake(message)` hands a problem to the automations on the extension's own listener and
  answers the conversation it opened. An attempt's end is heard on `api.events.onRunSettled`. `fakeExtensionApi` keeps each
  attempt asked for (`attempts`, answered by the test's `attempt`), and `owed(job)` and `openOwed(job, id)` ask the job's
  source as the daemon does; the plan and the bounds are the daemon's, which the fake does not stand in for.
- An extension declares the jobs it starts agent runs for (`contributes.modelRoles`, 2026-11-26, 2.52.0): an id, a
  label, an explanation, an icon and the setup it is suggested. The owner puts each on a model setup in Sandbox ▸ Agent
  ▸ Models beside the sandbox's own jobs, a run the extension starts through POST /agent names its job as `job` (one of the ids the sandbox's own table held
  until then may ride as `runRole`, which an older sandbox reads too),
  and `api.models.agentRun(role)` (and the kit's `useAgentRunPick`) take its id to name the model a press will spend.
  Switched off, its jobs leave that page and the owner's choices for them are kept. The ids the core's table held for
  the pipelines, deployments, maintenance, documentation and acceptance extensions are theirs now, unchanged. The setup
  is binding for a run the extension starts on its own (2026-12-14): POST /agent with the extension's token drops the
  provider, model, account, loop and model settings the body names (`agent`, `model`, `account`, `accountPicked`,
  `harness`, `effort`, `thinking`, `fast`, `autoPicked`), so the job's setup decides, and says so in one daemon log line
  rather than to the extension. A model a person picked in the host's picker rides only with them: forward it through
  `api.daemon.asCaller(api.caller(request))` and it applies as their own pick would. Wherever its powers are put to the
  owner (the approval card, an update asking for new powers, the Allowed list), `permissions.daemon: ["POST /agent"]`
  reads "starts agent runs on your models and subscriptions" with each declared job under it on the setup it will run
  on, which the owner can change there; with no job declared, it says its runs open on the sandbox's default models
  (2026-12-14).
- `api.models.rungs()` (2.86.0) reads the model ladder those jobs are placed on: each rung's id, the reader's name for it
  and its models in try order, a preset's as worked out from what is connected. It is read only, and optional on
  `IntenticApi`, since an older host has none ([model-rungs.ts](src/model-rungs.ts)). A job moves on the Jobs page; an
  automation's job moves through the automation's own save (`setup`).
- Three doors the core kept to its own features (2026-11-26, 2.53.0). A request through `/x/<id>` carries who is
  calling: `api.caller(request)` answers a person signed in (their tier, area ids, and the workspace `folders` those
  come to, with `reaches(path)`), a panel, a program's control token, another extension, or nobody on a sandbox without
  sign-in, read off an assertion the daemon mints for that extension alone, signed with a key no extension holds and
  good for two minutes. `api.daemon.asCaller(caller)` hands it back: POST /agent then starts the turn as that person,
  held to their access as the roster has it then; a panel, an agent or a person's own bearer cannot present one, and
  every other route answers by the extension's own reach. `contributes.publicRoutes` declares routes anyone on the
  internet may call at `/door/<id>/<path>`, each a power the owner approves: the daemon checks a call against the route's
  declaration (size, per-minute window, daily ceiling, an automation's allowed origins or its door key, proof of work, a
  provider's signature with a sandbox secret the extension never sees, a redelivery answered `duplicate`) before
  `api.publicRoutes.serve(handler)` hears it with a `PublicRouteVerification` saying what was checked; never through
  `/x`. And `contributes.listener.strangers` (`visitor`, `report`, or `contact` since 2.59.0) holds a source anyone on the
  internet reaches to the owner's floor for those wakes. `fakeExtensionApi` models them: `route(path, init, { caller, mintedAgoMs })` attaches
  an assertion, its fake daemon believes only those it minted and records the caller a call carried (`calls[].caller`),
  and `publicRoute(path, init, verified)` refuses a path no declared route answers, as the daemon does.
- `api.backend.available` reads the daemon's installed manifest. It is false when the manifest has no server and undefined when the host has no inventory for the extension. It describes the declaration, so the server may still be starting. It is read again at each access from the newest extension list the page holds, so a view left open across a daemon rebuild follows the rebuilt daemon.
- A backend hears CI and writes the activity feed (2026-11-26, 2.56.0): `api.events.onCi` hears each frame of the CI feed
  as the core's ingestion hears it from a forge (`events: ["ci"]`; a failed job's frame carries what the forge said of
  it, `failed`), one frame a batch and an empty batch after a gap in the stream; `api.activity.append(row)` writes a row
  in the sandbox's activity feed as the extension's own, undeclared. `fakeExtensionApi` emits `ci` frames and keeps the
  rows (`activities`). Main's fix agent, the pipelines extension's since then, is the first to use both.
- A backend hears the owner's computers come and go (2026-12-09, 2.66.0): `api.events.onDevices` hears which of them
  hold a connection to the sandbox, by connection key (`events: ["devices"]`), as the stream opens and again each time
  one comes or goes, the whole set each time, so a stream that dropped reads where things stand from its first frame.
  Main's fix agent uses it to go on with an owner step that waited on a computer that was away.
- A backend signs as the sandbox without holding its key (2026-11-28, 2.60.0): `api.identity.document()` answers the
  sandbox's public identity document, undeclared, and `api.identity.sign(purpose, payload)` has the daemon sign a JSON
  record with the sandbox's hybrid key (`permissions.identity: ["sign"]`, refused undeclared before anything is sent):
  hsig/1, Ed25519 + ML-DSA-87, since s2s/2 (2026-12-01, 2.61.0), Ed25519 + ML-DSA-65 before it. A record signed before
  still verifies, under the s2s/1 key the sandbox's document names as its `prev`. The signature covers the payload's canonical JSON under `ext:<publisher.name>/<purpose>`, so it
  verifies only as that extension's record for that purpose, never as one of the core's own; it comes back with the
  domain, the fingerprint and the document whose keys verify it. Anyone checks it with `verifyExtensionPayload` after
  `verifyIdentity`, both in `@intentic/sandbox-contract/s2s`, a wire subpath from this version with `.../schemas/s2s`.
  A payload is at most 256 KiB of canonical JSON, and the daemon answers 600 signatures a minute.
  `fakeExtensionApi` signs with a real key set it makes on the first ask (`identity`: `document()`, `keySet()`, and
  every record `signed`).
- An agent tool acts within the turn calling it (2026-11-26, 2.55.0), each power declared under `permissions.turn`,
  refused by the runtime before anything is sent when undeclared and by the daemon for anything the turn does not
  hold. A call's `ToolCallContext` carries `grants` (the sandbox browser accounts the turn holds, each with the sites it
  signs in on; the owner's browsers it holds; the cards of the extension's own kinds it holds) and a `ticket` good while
  the call runs. `api.browser.call(context, { account, tool, args })` drives the turn's own signed-in browser for an
  account it holds (`browser`), with the page's own tools only (`EXTENSION_BROWSER_TOOLS` in the contract's
  extension protocol) and only on the account's sites; `api.ownerBrowser.call(context, { browser, tool, args })` calls
  the owner's browser the turn holds through its peer door (`owner-browser`); `api.jobs.start(context, spec)` files a
  background job in the calling conversation (`jobs`), optionally in a lane of the extension's own, answers its id at
  once (the agent's `wait` collects it), and runs `spec.run(job)` in the backend once its turn comes, the job's `say`,
  `signal` (aborted on a stop) and its own ticket on the same grants in hand. Each rejects with the daemon's words when
  refused; a credential never comes back. `fakeExtensionApi` hands a call `grants` (the options' or the context's) and a
  ticket, answers `browser` and `ownerBrowser` calls with the test's handlers (`browserCalls`, `ownerBrowserCalls`),
  and runs jobs at once (`jobs`, `jobEnd(id)`, `stopJob(id)`), refusing what the daemon refuses.
- A cli card's `commandActions` entry says who decides its rule: `gatedBy: "sandbox"` (the default, the command guard
  refuses a denied or held command before it runs) or `"backend"` (the card's backend carries it out and asks the
  outward-action door, which decides, records it and drafts the approval on a hold), and what it comes to while no rule
  names it, `unruled: "allow"` (the default) or `"hold"` (2.52.0). `selfGated: true` is deprecated and read as both.
- This package is published to npm, and its API only grows within a major. `extensionApiVersion` moves when the API's own
  members change (see [Recording a version](#recording-a-version)), and a manifest's `engines.intentic` range is matched
  against it at load, failing closed.
- `./surface.json` dates every member to the version it arrived in: the two api objects' members, the manifest's keys and
  contribution points, this package's runtime exports (`moduleExports`) and the UI kit's (`uiKitExports`). The kit's
  `intentic-kit-check` reads it to hold an extension's `engines.intentic` floor to the names it imports. A group's
  earliest version is when its record began, so a member dated to it may be older.
- An extension may import the bare `@intentic/sandbox-contract` and the subpaths `EXTENSION_WIRE` lists (`./wire`,
  [src/wire.ts](src/wire.ts)); the `_extensions/**` lint override and `intentic-kit-check` refuse any other. The contract
  moves with the product release and is held to additions by its own `contract.lock.json`, so a change to it, or a
  subpath joining the list, needs no version here. A subpath leaves only in a major while an extension outside this repository
  imports it.
- From 2.36.0, settings choices can carry `enumItemLabels` and `enumDescriptions` for their labels and explanations.
- A cached read is keyed through the api, never spelled: `api.sandbox.readKey(procedure, input)` for one contract
  read, which is the host's own key for it, so a view shares the shell's entry and every push the daemon makes for that
  procedure; `api.sandbox.key(...names)` for anything else (a `json` route, a composite). The entry holds the
  procedure's whole answer, so a reader that wants part of it reshapes with `select` (2026-10-12: two packs had each
  keyed `roles`, one storing the answer and one a bare list, and whichever filled the entry broke the other). The
  editor's `queryKeys.guard.test.ts` reads the in-repo packs for a contract read under a hand-picked name. A paged
  (infinite) read is the exception: its entry holds pages, not the answer, so it keeps a name of its own.
- A view reads the daemon through `api.sandbox.query(spec)` (2.28.0), which is the shell's own `useSandboxQuery`. It
  asks only while the sandbox answers, is timed with the shell's reads, and reports a schema refusal as version drift
  in `error` rather than raw validation output. A paged or multi-query read still uses vue-query directly.
- Helpers every extension needs live here too: sandbox-scoped module state (`sandboxRef`, cleared on every sandbox
  switch), background polling for rail badges, `sandboxLedger` (whose writes reject rather than overwrite a file they
  could not read), `sandboxDocument` (a file of the extension's own read through the `conversions` its shape has had,
  by the contract's `readDocument`, and written with what a newer version of the extension put in it kept; every handle
  on one path shares one write queue), SSE and ndjson stream reading, and the
  payload for `api.workspace.openDiff`.
- Contribution points: `agent`, `appSources`, `automationTemplates`, `bin`, `capabilities`, `commands`, `documents`,
  `environment`, `files`, `listener`, `modelRoles`, `processes`, `publicRoutes`, `settings`, `sideViews`, `tools`,
  `viewers`, `views` and `watchKinds`, plus the
  manifest's top-level fields, all read off `CONTRIBUTION_POINTS` in
  [extension-manifest](../extension-manifest/src/points/index.ts).
- A side view (`sideViews`, `api.sideViews`) is something an extension shows in the editor's side panel for one input,
  beside whichever section the reader is in: the host owns the panel and the tab, the extension says what the tab reads
  (`describe`), where "Open in …" goes (`home`, also where a phone goes, having no side panel), and draws the body with
  the input bound. Its input is plain values, since a tab survives a reload and travels between windows, and its body
  never touches `api.route`, which belongs to the section beside it. With `links: true` it may `claim` links the chat
  renders, which then open beside the chat instead of in a new browser tab.
- A view's `asks` (`ViewAsk`) is deprecated and ignored since the Needs you inbox left the editor (2026-10-12); what a
  person owes an extension goes to `api.asks` (below).
- `api.inbox.register` (2.81.0) hands the host's one Inbox of findings this extension's problems: a source names one of
  its own declared views, `findings()` returns plain rows (facet, title, whose move it is, severity, the agent on it, the
  press that puts one on it), `open(id)` leads to that view or a side view on one, and `fix(id, press)` starts the agent
  with the run button's pick. Read `findings` off module state a `sandboxPoll` keeps, as a badge is. A registered
  source's view leaves the rail for the Inbox's tile and becomes one of the Inbox's places: drawn with `<SplitView>`,
  it gets the Inbox's column (Everything and every source's board) where its own `#rail` would dock, and that `#rail`
  folds above its body, so a board narrows in its header (`RepoPicker`) rather than an index. Optional on
  `IntenticApi`: an older host has none, and an
  extension that feature-detects it keeps its own tile there ([session/inbox.ts](src/session/inbox.ts)). A finding is a problem; a
  decision waiting on a person's yes is not one.
- `api.asks.register` (2.82.0) hands the host's one Asks page what a person owes this extension a decision on: a source
  names one of its own declared views as where the asks are handled in depth, `asks()` returns one `Ask` per decision
  (its filter, what is asked, where it goes, what to read before answering, a note, up to three presses with the yes
  first, `broken` when it already tried and stopped), and `open(id)` leads to that view on it. Read `asks` off module
  state a `sandboxPoll` keeps, as a badge is. A registered source's view leaves the rail, and the Asks tile counts its
  asks. Optional on `IntenticApi`: an older host has none, and an extension that feature-detects it keeps its own badged
  tile there ([session/asks.ts](src/session/asks.ts)). An ask waits on a person's answer; a problem found in the work is
  a finding, and goes to `api.inbox`.
- `api.shareLinks.open` (2.69.0) opens the host's Share dialog on a file, folder or conversation, or on a link already
  made, and answers the link it closed on. The link keeps opening while the sandbox is off; the list of links is
  `api.sandbox.rpc.shareLinks.list()` ([share-links.ts](src/share-links.ts)).
- `./protocol` exports only the version and the engines matcher, for the daemon, which cannot load the Vue-dependent
  barrel. `./runtime` and `./testing` are Node-only and free of Vue too.

## Hosted sleep

(2026-11-27, 2.57.0) A sandbox the platform hosts stops when nobody uses it, and its gateways' connections stop with it.
`api.sleep` is what an extension's Node code, the backend and every declared process alike (connector-runtime's
gateways get it as `ctx.api.sleep`), uses to hear what arrives meanwhile. Nothing is declared under `permissions` for
it; waking is a power of its own on the route.

- `contributes.publicRoutes[].wakes: true` marks a route whose calls may wake the sleeping machine. Its only `*` is an
  automation's (`automation: true`), so one URL names one path. The install dialog shows it as a power of its own ("a
  call to /<path> wakes the sandbox while it sleeps, which spends its awake hours").
- `api.sleep.wakeUrl(route, { automationId? })` answers the full public URL of such a route, `https://<sandbox>/door/<id>/<path>?wake=<secret>`,
  its `*` filled with `automationId` for an automation's route. The secret is minted once per path and kept with the
  sandbox's other door credentials, so the URL is the same on every call and after every restart: it is the one to put in
  Slack's Request URL or Telegram's `setWebhook`. The door takes `wake` off before the backend hears the call, which
  is then judged by the route's own protections as ever. Before every hosted sleep the daemon saves the SHA-256 of each
  such URL's secret with the platform while an automation on the extension's listener provider is switched on (the one
  the path names, for an automation's route); a call carrying it while the machine sleeps is answered 503 with
  `Retry-After` (60 seconds) and starts the machine, so the sender's retry is what the backend hears. Slack and
  Telegram retry; a sender that never retries loses what it sent while the machine slept. A wake that no person joins
  sleeps again five quiet minutes after its work, and 48 a day at most start the machine.
- `api.sleep.beforeSleep(handler)` runs `handler({ deadline })` right before a hosted sleep, after the doors were saved:
  every handler of every extension at once, under one deadline about ten seconds off, after which the machine stops
  whether or not they finished. Once handlers are asked, the sleep is never called off. A runtime holds one watch while
  any handler is registered (`POST /extension/sleep/watch`) and answers ready (`POST /extension/sleep/ready`) once
  its handlers are done, so the machine stops as soon as every extension is.
- `api.sleep.boot()` answers `{ afterSleep, requestWake }`: whether the last stop was such a sleep (the moment to undo
  what the hook did, say deleting a Telegram webhook to poll again), and whether the platform started this boot for a
  request at a wake door. It resolves within about fifteen seconds of the daemon's boot; a daemon from before 2.57.0
  answers false for both.
- `api.sleep.heard()` (2.58.0) answers where the messages are that Intentic's servers heard for this extension's own
  connections while the sandbox slept: a cli card declaring `sleepWatch` (Discord's), whose owner turned its consent
  switch on, had its credential held by the platform for the sleep, which noted each message for it (`{ service,
  connection, channelId, messageId, guildId?, at }`, never its words) and woke the sandbox. Fetch each and answer it as
  if it had just arrived. Handed over once (asking forgets them); empty on a sandbox the platform does not host; it
  rejects when the platform could not say, leaving them for another ask (`POST /extension/sleep/heard`).
- `fakeExtensionApi` models all of it as `fake.sleep`: `wakeUrls` lists the URLs handed out
  (`https://sandbox-fake.sbx.test/door/<id>/<path>?wake=fake-wake-secret`), `now()` tells every watch the machine is
  about to sleep and resolves with how many answered ready, `boot` is what `api.sleep.boot()` answers, and `heard` is what
  `api.sleep.heard()` hands over next, once.

## Work that outlives its view

(2026-12-16, 2.76.0) A view closes whenever the reader moves on; a push, a registration or a save does not stop with it.
Three members hand an extension the editor's own session tools, where it used to keep its own copies in module state.
Their types, the pure helpers and the fake are in [src/session](src/session).

- `api.operations` runs work in the editor's operations ledger. A key is made with `operationKey<Value, Failure?,
  Progress?>()(path)`, which types the run's value, failure and progress. `start(key, options)` runs `options.task`
  under it and answers when it ends: `ran`, `joined` or `refused`. A start while a run under the key still goes is
  refused unless `busy` says `queue` (wait its turn) or `coalesce` (join it, or replace the start already waiting). A
  run ends `done` with the task's value or `failed` with `failed`'s answer, a sentence or a function of the error
  (`giveUpMs` aborts the task's signal and fails it). `use(key)` is one key's run for a view, and `watch(scope)` every
  key under a prefix. A run that ends with nothing watching raises a receipt, worded from `done` or `failed`, whose Show
  returns to the route it was started on, and stays until the next view has shown it and closed (`keep` holds it until
  `dismiss`). The host files an extension's keys under `ext/<its id>/`, so it reaches neither another extension's runs
  nor the editor's; runs are kept per sandbox. A run kept by the window alone ends with the page.
- (2026-12-16, 2.77.0) `record: { leaseMs? }` in a start's options has the sandbox keep a record of the run too. The
  start claims its key there first, so a reload, another browser or another computer is handed the run as running,
  with its progress and lines, and its start of the same key meets it as busy instead of running beside it. The record
  settles with the run's end. If the window that ran it stops renewing the claim for `leaseMs`, the sandbox lets it go
  as abandoned and the key is free again. `OPERATION_RECORD_LEASE_MS` gives the default lease (30 s) and the bounds
  (5 s to 30 min). The value and progress must be plain JSON. A run handed over this way fails with the notice its
  starter's failure carried. `fakeSessionApi({ records: fakeRecords() })` lets two sessions share one store, so a test
  can stand the second for the reload or the other computer; `records.lapse(key)` is a lease running out. Runner
  registration in the pipelines extension is the first run backed this way.
- (2026-12-16, 2.79.0) When a backed run's work is one sandbox request, the task names the record on that request:
  `api.sandbox.rpc.system.registerDeviceCiRunner(input, recordedCall(report.undertaking))`. A route that serves records
  then holds the record while the request runs and settles it with the answer, or with the refusal worded under
  `record.failed` (the run's `failed` sentence unless said, the refusal's message as the detail). A page reloaded
  meanwhile reads how the work ended instead of "not known", and the lease can stay at its default. The page's own
  end (a dropped connection included) changes nothing meanwhile, and the call waits for its answer however long the
  work takes. A route that serves no records leaves the name unread, and with no record `recordedCall` adds nothing.
  In tests, `records.serve(report.undertaking, work)` stands for the sandbox serving the request and
  `session.unload()` for the page that made it being gone.
- `api.autosave` sends saves the host holds: `save(key, value, write, delayMs)` keeps the newest value per record and
  writes it after the delay, one write at a time, and leaving the page (`pagehide`) sends what waits. `of(key)` says
  `waiting`, `saving` or `failed` with the error, kept per sandbox until the next change. Keys are namespaced as
  operations' are.
- `api.notify` is the app's receipts: `report` shows one now, `queue` waits behind the one showing.
- `rebasedDraft`, `sameDraft` and `sameValue` carry a form's unsaved edits onto a record that changed under it: a field
  the reader edited keeps their value, every other field takes the record's.
- `./session-testing` holds `fakeSessionApi()`: the three members as an extension's tests need them, with the host's
  busy modes, receipts and sandbox scoping, its `receipts` and a `pagehide()`. `fakeRecords()` is the sandbox's record
  store for sessions made over it (`fake-records.ts`). It loads Vue, unlike `./testing`.
- The members are required on `IntenticApi`, so an extension that uses them declares `engines.intentic: "^2.76.0"`; an
  older host refuses to load it rather than handing it an api without them. The pipelines extension's runner presses and
  the git-history tab's push and commit actions are the first on them.

## Recording a version

A new version is needed when one of these changes, and for nothing else: a member of `IntenticApi` or
`ExtensionServerApi`, a runtime export of this package, a name of the UI kit, or the manifest schema at any depth (its
descriptions apart). To record one:

1. Raise `extensionApiVersion` in [src/version.ts](src/version.ts), a minor for an addition, with a line above it on what
   it adds.
2. In [src/surface.json](src/surface.json), raise `version` to match and add each new member to its group, dated to that
   version: `"openDevice": "2.80.0"` under `terminalApi`.
3. Run `pnpm --filter @intentic/web test src/extension-host/tests/surface-guard.test.ts`. It names any member not
   recorded yet, and prints the `manifestSchema` digest to copy in when the manifest changed.
4. Raise the "current API" on the docs site: `host.astro` and `manifest.astro` in `_site/site/src/pages/docs/build`.

A member leaves only in a major, and a name a bundle links (the kit's, this package's exports) only after it was declared
deprecated, at or past the floor that set (the kit's list is `extensionUiDeprecated` in
[names.mjs](../extension-ui/names.mjs)). Its line stays in `since`, and a `left` map beside it, in the same groups, names
the major: `"left": { "uiKitExports": { "RepoRail": "3.0.0" } }`. (2026-10-15: `RepoRail` had been removed on 2026-10-12
with no version, and installed extensions importing it failed to load.)

## Key files

- [src/api.ts](src/api.ts) — `IntenticApi`, `ExtensionContext` and the module shape a bundle exports.
- [src/server.ts](src/server.ts) — `ExtensionServerApi`, the backend half.
- [src/runtime.ts](src/runtime.ts) — the backend api built for the host and for a process, activation and its deadlines.
- [src/problems.ts](src/problems.ts) — `api.problems`: a problem, the agent on it, and the wake that hands it to automations.
- [src/testing.ts](src/testing.ts) — `fakeExtensionApi`, a backend under test on a fake daemon.
- [src/version.ts](src/version.ts) — `extensionApiVersion` and what each version added.
- [src/surface.json](src/surface.json) — the version each member of the public surface arrived in, the UI kit's names included.
- [src/wire.ts](src/wire.ts) — the parts of the wire contract an extension may import.
- [src/scope.ts](src/scope.ts) — module state that belongs to one sandbox.
- [src/background.ts](src/background.ts) — `sandboxPoll` and `sandboxLedger` for work done off screen.
- [src/session](src/session) — `api.operations`, `api.autosave` and `api.notify`'s types, `operationKey`, the draft
  rebase, and `fakeSessionApi` (`fake-session.ts`), those members under test.

## Commands

```sh
pnpm --filter @intentic/extension-api test
```
