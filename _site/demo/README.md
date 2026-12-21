# demo

The interactive demo at intentic.dev/demo/: the real editor built from `@intentic/web` source, with its network replaced by an in-browser world of the platform, the sandbox daemons and the services around them.

```mermaid
flowchart LR
    visitor["Visitor at /demo/"] --> app["Real editor<br/>@intentic/web"]
    app -->|"fetch · XHR · WebSocket · WebTransport"| demo(["demo<br/>transports"])
    app -->|"window.google · element addresses"| world
    demo --> platform["platform.ts<br/>api-contract-typed answers"]
    demo --> daemon["daemon.ts<br/>sandbox-contract-typed fixture"]
    demo --> recorded["terminal.ts · browser.ts<br/>recorded sockets"]
    platform --> world["world/<br/>account, sandbox registry, machines,<br/>addresses, Google, elements"]
    daemon --> world
    daemon --> areas["daemon/&lt;area&gt;/<br/>board · git · workspace · machine<br/>extensions · account · apps"]
    daemon --> fixture["fixture/<br/>workspace, fleet, transcripts"]
```

- Runs entirely in the visitor's browser. `main.ts` lets the landing page's hero seal its storage first (`embed.ts`) and then loads `boot.ts`, which swaps `fetch`, `XMLHttpRequest` and `WebSocket` for handlers bound to `*.demo.invalid` origins, and answers a `WebTransport` session there as one that never opens, so terminals take the socket shim, seeds a session and open chat tabs into the storage keys the app already reads, then imports the app's own `main.ts`. No app module knows the demo exists, and a request that escapes the handlers dies on the reserved `.invalid` TLD.
- The fixture daemon is typed by `@intentic/sandbox-contract`. `@intentic/contract-serve` resolves a request with the contract's own route matcher and parses its input, so a contract change breaks this package's typecheck before it breaks the landing page.
- `unserved.ts` lists every contract route the fixture doesn't answer, each with its reason, and none of them is a gap a visitor can reach: every route the editor calls is answered, a machine's and a sign-in's included (2026-10-27). What is left is what the editor never sends: the `ic` CLI's, an agent's tools', a paired machine's, a listener's, the owner's site's widgets. Whether the list is complete is a report, not a gate: the nightly `demo-routes` job runs `scripts/unserved-report.ts`, which warns about each route neither served nor listed and each listed route the fixture now serves or the contract dropped, and exits 0. An unanswered request answers 404 and logs its reason, and the console boot line reports how many routes are served.
- **The world** (`src/world/`) is the state both fakes write: the account and its sandbox registry (`sandboxRegistry.ts`: create, rename, delete, restore, attach and the identity pin that lists an attached sandbox here, setup codes), the machines behind those rows (`machines.ts`: a code redeemed stage by stage, a machine of ours provisioned, woken, released), the plan, tokens, organisations and invites, and which addresses a sandbox answers at (`addresses.ts`). So Add sandbox works on every lane: a connected machine streams `ic sandbox connect`, its `[phase]` lines moving the progress step by step, and the new sandbox checks in just after its last line; a machine of ours walks its boot; the command for a server is "run" a few seconds after it is shown, since nobody can paste it from a web page; and an address typed into "One already running" is answered as the visitor's own sandbox (one with `offline`, `down` or `nothing` among its labels answers as nothing, so the failure card is there to see too). A sandbox made on the page answers as its own first day (`world/fresh.ts`): its name, an empty board, nothing waiting, and in the home recording an empty home conversation of its own (`fixture/home/sandboxAt.ts`) rather than the shop's; the rest it shares with the demo's fixture.
- Pipelines reads its board and jobs, forgets failures, and starts repair conversations through its extension backend namespace. The fixture keeps those routes in `src/daemon/board/ci.handler.ts` alongside the core routes for rerun, dispatch and cancel.
- **The platform** (`platform.ts`, `src/platform/`) is held to `@intentic/api-contract` the way the daemon is held to its contract: `platform/serve.ts` resolves `/rpc/*` by the contract's own routes, parses each input with the procedure's schema and types each handler by its output, and `platform/platformUnserved.ts` lists what it leaves out, held both ways by the typecheck. `pnpm smoke:platform` sends one request per served procedure and parses each answer.
- **Google** is the demo's too (`world/identity.ts`): Google Identity Services on `window.google.accounts.id`, the global the editor reads before it would load Google's script, signs the visitor in as the demo account, and a credential is seeded where the editor caches one. Without it every press that needs a Google token (attaching an address, a machine of ours, a new sandbox's first session) waited for good.
- **Addresses handed to elements** (a `<video>`'s source, a download link, a preview frame) go through the editor's one seam for them, `client/endpoint/elementAddress.ts`: a host that reaches its sandbox through a channel elements cannot use puts a resolver on `window.__INTENTIC_ELEMENT_ADDRESS__` before boot. The demo's (`world/elements.ts`) maps them onto `/demo/__sandbox/…`, which its service worker (`world/element-worker.js`, served and built by the `elementWorker` plugin in `vite.config.ts`) relays to the page's own handlers, byte ranges included; a preview frame, whose opaque origin no worker sees, gets one self-contained document.
- The switcher chrome picks a mode: `Minimal`, `Curated`, `Everything`, `Showcase`, `Documents`, a sample workspace for office tasks, or `Fresh`, a sandbox on its first day with nothing in it and only the free trial to run on, which is where the getting-started checklist and the first-run board are seen (`?mode=minimal|default|full|showcase|desk|fresh`). `?mode=first` is an account with no sandbox at all, and `?mode=welcome` the same before signing in: the two faces of Home's first run (`HomeNoSandbox.vue`), which no other mode reaches since each serves at least one sandbox. `?as=maintainer|collaborator|viewer|guest` shows the app as a lesser grant, and its daemon holds that grant to every route's floor with the daemon's own check, answering what it would refuse with the daemon's own refusal and logging it (`src/floors.ts`): the editor foresees those and never sends them, which `_tools/e2e/access/` checks screen by screen. `?ai=<keys>` holds that lesser grant to some AI accounts, as Access ▸ People writes them (`?ai=codex:chatgpt-ada`, or `?ai=gemini` for every account of a provider), which is how the model picker's "not shared with you" states are looked at; `?ai=all` lifts it. All three stick per tab, and switching reloads. `Showcase` is what the site's and the repository README's screenshots are taken of. Every mode but `Everything` is served quiet: the same agents, files and conversations without the states the recording otherwise packs in to be explored (cooling caches, reactions, open needs, a failing pipeline, a plugin's warning). `Everything` keeps them all; the screenshots harness can quiet it too, through a session key only it writes (`src/mode.ts`, `demoQuiet`). `?outage=busy|restarting|down|fixing|needs-you|fixed|hosted|asleep|hosted-asleep` acts out a sandbox that stops answering, at the same seams a real one does (`src/outage.ts`), so the diagnosis and the recovery panel can be looked at; `?outage=none` ends it. `hosted-asleep` is a visitor coming back to their cloud sandbox after Fly stopped its machine: it answers only once the page has asked `sandbox.wake`, twenty seconds later, so `/demo/start/hosted?mode=fresh&outage=hosted-asleep` walks the cloud entry opening it and the page saying it is starting. `?move=fails` makes a move of the sandbox serving the page (Devices ▸ Placement, a machine page's "Move to…", the Overview's "Runs on") fail after its handover: the page goes quiet for the plan's gap, then the sandbox answers again on the computer it left, so the window's "back on" receipt can be looked at (`src/daemon/moves/sandboxMoves.handler.ts`); `?move=lands` ends it. `?shareLinks=no-platform|not-offered|unreachable` serves a sandbox that cannot make shared links (no platform, a platform that keeps none, or one not answering now, with the links already made still listed), so the Share dialog's and the Public tab's notices can be looked at (`src/daemon/extensions/share-links.ts`); it is kept in the tab's `intentic.demo.shareLinks` session key, and `?shareLinks=none` ends it. `?backup=<scenario>` serves a sandbox that backs up by itself with its first repository backed up, waiting, sending, unpublished, without a remote, sent as a pull request, being fixed by an agent, or stopped by one of the backup problem kinds (`remote-ahead`, `secret`, `protected`, …), so the Save panel's backup line, the review banner and the attention row can be looked at (`src/daemon/git/backup.ts`); `?backup=none` ends it. `?models=none` serves a sandbox with nothing a chat can run on (no account, no trial, no endpoint), the first run the chat's account notice and Home's in-place Models are checked against (`src/mode.ts`, `noModels`); `?models=any` ends it. `?checkout=idle|drift|building|image|swap|held|done|failed` serves a sandbox built from its checkout, so the Sandbox overview's "Built from your checkout" group can be looked at: the PC's distro holds the checkout, `drift` and the states after it advertise a sandbox behind the page (parts missing, parts shaped a little differently), and the rest are a rebuild met at that point, which answers the card's device commands (hold, release, cancel, start) and runs on at a real rebuild's pace to a swap that restarts nothing (`src/daemon/checkout/rebuild.ts`); `?checkout=none` ends it.
- **The sandbox runs it.** The repository's `.intentic/run.json` declares it as the `demo` app (`pnpm -C _site/demo dev`), which the Apps view's Sandbox lane and its preview's tab start. Handed the run's `PORT`, `scripts/dev.mjs` runs Vite in the foreground on that port instead of a conversation's managed preview, `vite.config.ts` accepts the preview proxy's `preview-intentic--demo-<sandboxId>.<zone>` host, and the bare origin redirects to `/demo/`. Without a `PORT` nothing about the other two ways to run it changes.
- `vite.config.ts` reuses the app's `vite.shared.ts` and builds into `_site/site/public/demo/` (gitignored), so the demo ships same-origin with the site. The marketing screenshots (`_tools/e2e/shots/capture.mts`) and the promo recording (`_tools/e2e/promo/record.mjs`) are taken from the demo.
- `/demo/home?mode=home` shows three sandboxes with custom marks in the left rail (a shop, Research, Personal), connected Claude and Codex plan limits on the right, and a home conversation per sandbox that **plays a turn of real work** when it is first opened: the shop's agent walks the checkout in the browser, finds Germany shipping free, fixes the rate table, tests it and asks before putting it live; Research sends three subagents to rival shops at once and writes a brief; Personal checks the calendar, finds trains, asks before paying, books them and sends them on. Each story is a list of agent events (`fixture/home/shop.ts`, `research.ts`, `personal.ts`, written with `story.ts`), played by `turn.ts` through `/agent/attach` as a real run streams, so the real chat draws it; a question it parks on answers itself with its first choice after seven seconds unless the visitor answers first. The sandboxes are told apart by their daemon addresses (`fixture/home/sandboxes.ts`: each has its own `*.demo.invalid` origin, and a handler reads the one it was asked at from `ProcedureCall.url`), so a switch in the rail switches the conversation, the turn and the home card the board and the chat's status line read (`daemon/homeCards.ts`); a turn keeps playing while another sandbox is on screen. `fixture/home/logos.ts` supplies the sandbox images. `?mode=hero` serves a calm board (one agent at work, one finished, nothing asking) with the checkout agent's chat docked beside it, its plan waiting on Approve, so the landing page's frame shows an agent's work rather than an empty chat; the screenshot harness captures it as `hero-home` in both site themes.
- **Plans and the bill** (`world/plan.ts`, `platform/billing.handler.ts`): every cloud sandbox is on Free, Standard or Max, and `Everything` (and `Busy`) adds three beside the laptop: `scratch` on Free, short of hours and out of memory three times this week; `api-staging` on Standard; `docs-site` on Max, going down to Standard at renewal; plus a Standard plan paid for that no sandbox is on. Billing, each one's Plan card on Overview, the change dialog and the new sandbox's plan picker act on them: an upgrade walks its restart in five-second steps (kept as a function of when it started, so a reload finds it where it got to), the first resize to Max is put back once so its Try again can be seen, and checkout and the portal are paid the moment they are asked for. The plans outlive a reload of the tab (`sessionStorage`); the sandbox rows do not.
- **The landing page's hero runs this demo live** in an iframe named `intentic-demo-hero` in both colour schemes, which is how `src/embed.ts` knows it is embedded: the name survives the frame's reloads, where a query parameter would not. Embedded, the demo serves the `hero` mode and opens on `/home`; swaps `localStorage` and `sessionStorage` for in-memory stores and refuses every IndexedDB open, so nothing played in the hero reaches the visitor's own `/demo/` and every visit plays its turns from the start; keeps tool calls folded, so the chat shows the agent's plan rather than the files it read; docks the chat at its widest useful width (`ui-chat-width` 644), which the page's 1792×1008 frame leaves the board three lanes beside; holds programmatic focus until the visitor presses inside the frame and puts the page's scroll back after every scroll the app asks for; lets wheel and touch scrolling chain to the page; signs out into the demo rather than the site; and posts `intentic-demo:ready` to the page once the app marks its first view (`boot:view`). In the home recording, a bubble beside the rail (`src/railHint.ts`, never in the screenshots) tells a first-time visitor that the icons are the way into each sandbox, until they press the rail, step inside or close it; the account's trash is empty there, so the account menu has no Recently deleted. The page's half is `_site/site/src/components/landing/live-demo.ts`.

The fake platform also answers the public model browsing feed from `DEMO_CATALOGS`, using the same model IDs and
labels as the fake daemon. A fresh sandbox therefore exercises disconnected browsing separately from account access.

## Key files

- [src/main.ts](src/main.ts) — the entry: the hero's sealed storage, then everything else, imported dynamically so nothing that reads storage runs before the seal in a production build.
- [src/boot.ts](src/boot.ts) — boot order: transports, Google, seeded storage, switcher, then the app.
- [src/transport.ts](src/transport.ts) — which requests the demo claims and which pass through.
- [src/daemon/procedures.ts](src/daemon/procedures.ts) — every contract group the fixture daemon answers, by the area file that answers it.
- [src/unserved.ts](src/unserved.ts) — every route the demo leaves unanswered, and why: its real coverage.
- [src/platform.ts](src/platform.ts) — the platform's answers, each group from `src/platform/`, held to the api contract.
- [src/world/sandboxRegistry.ts](src/world/sandboxRegistry.ts) — the account's sandboxes as live state, written by the platform and the machines alike.

## Layout

| Path | Role |
| --- | --- |
| `src/daemon/<area>/` | The fixture daemon by area (`board`, `git`, `workspace`, `machine`, `extensions`, `account`, `apps`): each contract group's `<group>.handler.ts` beside the stores it reads and writes, and the raw routes as `<name>.routes.ts`. `apps/` is the Apps view's programs with a window: the sandbox's and ada-pc's docks, a catalog of about two dozen listings with how each would run in each place, and installs that really move (`?mode=full` adds one that failed and one whose installer waits) |
| `src/daemon/procedures.ts`, `raw.ts`, `doors.ts` | The tables that assemble the areas, and the type each group's handlers are held to |
| `src/world/` | The state outside one sandbox: account, registry, machines, plan, tokens, organisations, addresses, Google, element addresses |
| `src/platform/` | The platform's answers per group (`<group>.handler.ts`), its dispatcher and its unserved list |
| `src/turn.ts` | Scripted agent turns streamed on `/agent/attach`, parking on plans and questions |
| `@intentic/contract-serve` | The dispatcher standing in for the daemon's OpenAPI handler, and the event-iterator wire format |
| `src/terminal.ts`, `src/browser.ts` | Recorded terminal and browser-view sockets; `src/browserPoint.ts` answers Point mode's `inspect` and `capture` off the recorded drawings |
| `src/switcher.ts` | The mode buttons, plain DOM, mounted before the app |
| `src/fixture/` | The data: files, repos, fleet, transcripts, automations, the desk workspace |
| `vite.config.ts` | Shared app build, base path, port, output directory, the shared optimizer cache, a managed preview's idle stop and the element worker |
| `scripts/dev.mjs` | `pnpm dev`: Vite in the foreground by hand, this conversation's managed preview in an agent's turn |
| `scripts/smoke-daemon.ts`, `scripts/samples/` | One request per served daemon procedure, its input from `<group>.samples.ts`, answers parsed by the contract schemas |
| `scripts/unserved-report.ts`, `scripts/node-bundle.ts` | The nightly report of routes out of step with `unserved.ts`; the Vite bundle for Node it and the smoke share |
| `scripts/smoke-platform.ts` | The same for the platform's procedures |
| `vendor/` | [Pinned first-party extensions](vendor) the demo runs |

## Dev server: by hand, or one managed preview per conversation

`pnpm dev` (`scripts/dev.mjs`) syncs `vendor/` and then starts Vite one of two ways (2026-10-27):

- **By hand** (no conversation stamp in the environment): in the foreground on `http://127.0.0.1:47146/demo/`, as
  before; arguments go to Vite.
- **In an agent's turn** (`INTENTIC_TURN_OWNER` names its conversation): the conversation's **managed preview**,
  which the `preview demo` command also starts. A second start finds the first; a new one starts in the background
  on the conversation's own port in 47150-47199, at `http://<conversation>.demo.localhost:<port>/demo/`, so each
  conversation's seeded sign-in and chosen look stay in its own origin. The command prints the address once the server
  answers and returns; the server outlives the turn. It writes a record (`@intentic/constants/dev-previews`), which
  `vite.config.ts`'s `previewKeeper` keeps current while the page is used and which the daemon reads to spare the
  server from the sweep that ends a finished turn's processes (`_sandbox/sandbox/src/processes/dev-previews.ts`).
  It stops by itself after 10 minutes with no request and no open HMR client, and at most 3 run across the sandbox:
  starting a fourth stops the least recently used. The reason is kept, and that conversation's next start prints it.
  `--stop` and `--list` stop this conversation's and list every one. `INTENTIC_PREVIEW_DIRECT=1` forces the
  foreground server in a turn.

Why: on 2026-10-26 five to seven conversations each ran a demo server of their own at 1.5-1.9 GB, up for the whole
turn and idle most of it, on one 21 GB sandbox, and the skill's `pkill -f vite`, run by one of them, stopped all of
them. One server measured 0.8 GB resident warm and 2.2 GB at its peak while the optimizer bundled (2026-10-27).

The optimizer cache is not in `node_modules/.vite`: it is shared between every tree with the same lockfile, config
and optimizeDeps list, under `/tmp/intentic-vite/demo-<hash>/` (`_editor/web/vite.shared.ts`, `sharedCacheConfig`).
A cold key takes a minute or two to bundle monaco, mermaid and shiki; every later start reuses it.

## Commands

```sh
pnpm -C _site/demo dev        # by hand: http://127.0.0.1:47146/demo/; in a turn: this conversation's preview (`preview demo`)
pnpm -C _site/demo dev --stop # in a turn: stop this conversation's preview
pnpm -C _site/demo build      # into _site/site/public/demo/
pnpm -C _site/demo smoke
pnpm -C _site/demo smoke:platform
pnpm -C _site/demo typecheck
```

The demo typecheck includes the editor source and uses the same 12 GiB V8 heap limit as the editor.
The previous 6 GiB limit exhausted its heap on a cold CI check (2026-10-25), and the 8 GiB one did the same on 2026-11-29 after the editor had already moved to 12 GiB.
