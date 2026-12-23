# sandbox

The Node daemon at the center of every sandbox: it runs coding agents in git worktrees, serves the workspace to the editor, and lands their work.

## Key files

- [src/main.ts](src/main.ts) — boot phases in the order the daemon needs.
- [src/composition.ts](src/composition.ts) — service slices, dependency order and reaction wiring.
- [src/app.ts](src/app.ts) — HTTP middleware and the raw and contract route doors.
- [src/router.ts](src/router.ts) — domain route factories assembled into the contract's shape.
- [src/agent/run/stream-agent.ts](src/agent/run/stream-agent.ts) — one turn, from placement to settlement.
- [src/runtimes/runtime-table.ts](src/runtimes/runtime-table.ts) — provider and harness adapter selection.

## Find the implementation

Start with the behavior, then follow the owning module's imports. `agent/` prepares and runs turns; `runtimes/`
adapts providers and harnesses to that engine. `conversations/` owns durable conversation identity, live actors,
fleet cards, worktrees and landing. `sessions/` stores and reads provider sessions and transcript frames; a
conversation can continue across several provider sessions. These boundaries follow ownership rather than the
word “agent” in the UI.

| Behavior | Start here | Follow for |
| --- | --- | --- |
| Start, continue or recover a turn | [agent/run/stream-agent.ts](src/agent/run/stream-agent.ts) | [turn admission](src/agent/run/turn/turn-admission.ts), [resume and recovery](src/agent/run/turn/turn-resume.ts), [provider/session routing](src/conversations/registry/routing.ts) |
| Run the Claude Code loop | [harness/claude-code-runner.ts](src/agent/run/harness/claude-code-runner.ts) | [SDK stream frames](src/agent/run/harness/claude-code-stream.ts), [harness planning](src/agent/run/harness/harness-plan.ts); this harness also serves other providers |
| Add or repair a runtime | [runtimes/runtime-table.ts](src/runtimes/runtime-table.ts) | The selected provider adapter and its execution module; [what every adapter's turn is mounted](src/runtimes/daemon-tools/door-tools.ts); [how a loop asks a person](src/agent/person/person.ts); [Claude's adapter](src/runtimes/claude/claude-provider.ts) connects to the shared harness. Adding a provider is a row in the contract's `PROVIDER_SPECS` (`models/provider-specs.ts`) and one in its trait table `PROVIDER_TRAITS` (`models/providers/provider-traits.ts`: hub travel, compliance hosts, effort scale, sign-in shape, placement…), which the compiler makes complete; surfaces read a trait, never `provider === "x"` |
| Change conversation state or cards | [registry/agents-registry.ts](src/conversations/registry/agents-registry.ts) | [actor decisions](src/conversations/actor/conversation-decide.ts), [title policy](src/conversations/registry/naming/title-policy.ts), [summary projection](src/conversations/registry/projection/agent-summary.ts) |
| Page or reconstruct a transcript | [conversations/transcript-page-answer.ts](src/conversations/transcript-page-answer.ts) | [session storage](src/sessions/session-store.ts), [session readers](src/sessions/sessions.ts) |
| Change a turn's prompt | [agent/prompt/system-prompt.ts](src/agent/prompt/system-prompt.ts) | [guidance assembly](src/agent/prompt/guidance.ts) and the selected runtime's prompt adapter |
| Change what a weaker or local model is sent and holds | The contract's `HARNESS_PROFILE_SETTINGS` (`models/harness/harness-profile.ts`: the table and the rule that picks a row) | [the facts it is asked with and the role it narrows](src/agent/run/decide/harness-profile.ts), [where a turn resolves it](src/agent/run/decide/turn-premise.ts), [what the window sheds](src/agent/prompt/window/context-trim.ts), [the window it refuses under](src/agent/prompt/window/context-budget.ts), [the Claude Code loop's tools, env and settings](src/agent/run/decide/profile-loop.ts), [how long a local server is waited for](src/agent/run/decide/turn-timeouts.ts), [the loop a lean endpoint turn moves to](src/agent/run/decide/turn-loop.ts), [Pi's config straight at the endpoint](src/runtimes/pi/pi-endpoint.ts), [where weak-model output is repaired](src/runtimes/pi/pi-output.ts) |
| Back up the main tree, or find why its work is not on the remote | [git/remote/backup/backup-status.ts](src/git/remote/backup/backup-status.ts) | [when it sends](src/git/remote/backup/backup-schedule.ts), [the one send and its gates](src/git/remote/backup/backup-send.ts), [what it hears](src/git/remote/backup/backup-feeds.ts), [following the remote](src/git/remote/follow-origin.ts), [the secret check](src/git/remote/backup/backup-secret-gate.ts), [the pull-request destination](src/git/remote/backup/backup-review.ts), [a problem handed to an agent](src/conversations/land/settle/backup-handover.ts), [the owner's edits saved on quiet](src/conversations/land/saves/quiet-save.ts); how a refusal is read is the contract's `schemas/git/backup-problem.ts` |
| Create a worktree or land work | [worktrees/worktrees.ts](src/conversations/worktrees/worktrees.ts) | [landing](src/conversations/land/land.ts) and [turn placement](src/agent/run/placement/turn-placement.ts) |
| Know who else changes a file, or held work the main line moved under | [files-in-flight.ts](src/conversations/files-in-flight.ts) | [drift](src/conversations/overlap/branch-drift.ts), [who is told](src/conversations/overlap/branch-drift-news.ts), [the fleet's view](src/conversations/recall/fleet-overlap.ts) |
| Carry a conversation on by itself: a loop's rounds, or a turn stopped on a large context | [loops/loop-runner.ts](src/loops/loop-runner.ts) | [context stops](src/loops/context-continue.ts), [`agents loop` and `agents continue`](src/loops/fleet-loop.routes.ts), [what a round is told](src/loops/loop-brief.ts) |
| Schedule or fire an automation | [automations/scheduler.ts](src/automations/scheduler.ts) | [admission and concurrency](src/automations/fire/automation-fire.ts), [wake execution](src/automations/fire/run-fire.ts), [fire options](src/automations/fire/fire-options.ts) |
| Put an agent on a problem an extension found (a failed run, an issue, an error), or see why one started by itself | [extensions/problems/problems.ts](src/extensions/problems/problems.ts) | [the rule and bounds for starts nobody pressed for](src/extensions/problems/unasked-rule.ts), [the doors of `api.problems` and what a source's backend is asked](src/extensions/problems/problems.routes.ts), [who started which conversation, and unasked](src/extensions/runtime/extension-conversations.ts); the plan for a press is the contract's `state/fix-attempt-plan.ts`. The daemon's own backup hand-over is separate (above) |
| Snapshot or restore the apps' state (browser profiles, app settings) | [app-state/app-state.ts](src/app-state/app-state.ts) | [what is taken](src/app-state/app-state-roots.ts), [the store](src/app-state/snapshot-store.ts), [retention](src/app-state/retention.ts), [what a restore changes](src/app-state/restore-plan.ts), [App-state snapshots](#app-state-snapshots) below |
| Install, open or remove one of the sandbox's own Linux apps from the Apps view | [native-apps/debian/linux-apps.ts](src/native-apps/debian/linux-apps.ts) | [the catalog](src/native-apps/debian/linux-catalog.ts), [jobs and cancel](src/native-apps/debian/jobs.ts), [what a run showed](src/native-apps/debian/checked.ts), [the real system](src/native-apps/sources/debian-source.ts), [The Apps view's Linux apps](#the-apps-views-linux-apps-2026-12-21) below |
| Keep a record of long work a client started, so a reload or another computer finds it going and cannot start it twice | [undertakings/undertakings-store.ts](src/undertakings/undertakings-store.ts) | [the routes and who may call them](src/undertakings/undertakings.routes.ts), the contract's `schemas/undertakings.ts`; held in memory only, pushed as the `undertakings` runtime domain. A route whose request does a record's work wraps it in `servingUndertaking` (registering a CI runner does): a request naming the record (`x-intentic-undertaking`) holds it while it runs and settles it with its answer or refusal. Not an agent's background `jobs`, nor its `processes` |
| Share a file, folder or conversation as a link that opens while the sandbox is off | [share-links/share-links-service.ts](src/share-links/share-links-service.ts) | [what is copied](src/share-links/share-links-snapshot.ts), [sealing and uploading it](src/share-links/share-links-publish.ts) (ishare/1, the platform's `share*` routes), [the guardrail on a link an agent makes](src/share-links/share-links-gate.ts), [the keys kept in the auth root](src/share-links/share-links-store.ts), and the agent's `bin/share-links` |
| Pay an x402 or MPP endpoint from the wallet, or learn what became of a payment | [wallet/payment-offer.ts](src/wallet/payment-offer.ts) | [paying one approved request](src/wallet/wallet-pay.ts) (on Solana, [the transaction it builds](src/wallet/wallet-pay-svm.ts)), [x402 challenges](src/wallet/x402.ts) and [MPP's, of which the `usdc` and `solana` charge methods are paid](src/wallet/mpp.ts), [the ledger](src/wallet/wallet-ledger.ts), [the platform's signer and its policy](src/wallet/wallet-signer.ts), [closing uncertain payments](src/wallet/wallet-reconcile.ts), [audit events](src/wallet/wallet-audit.ts). The key is the platform's: a payment the daemon would pay unasked can still need the owner's approval there, and one whose signature left is marked failed only once the platform or the chain shows it expired unused (2026-12-21) |
| Buy at an ordinary merchant with a card made for one purchase (`wallet card`, 2026-12-21) | [wallet/cards/card-gate.ts](src/wallet/cards/card-gate.ts) | [the owner's card or need](src/wallet/cards/card-offer.ts), [making the card and handing over names](src/wallet/cards/card-issue.ts), [the platform's card door](src/wallet/cards/card-platform.ts), [the purchase record](src/wallet/cards/card-store.ts), [a live card's details, in memory, released only to the merchant's page](src/secrets/cards/card-secrets.ts), [what became of each card](src/wallet/cards/card-reconcile.ts), [the browser locked against reading a typed card back](src/browser/tools/page/card-entry-lock.ts). Every purchase asks the owner; the agent gets secret names and the last four digits, never a value; an issue call the platform did not answer is reconciled from the platform's record, never asked again. The card's details are never written to disk, but an unfenced turn running as root could read the daemon's memory: the platform's single use, amount limit and minutes of life are what bound a card then |

From the repository root, locate source first and then read the tests beside the owning seam:

```sh
rg -n 'provider session' _sandbox/sandbox/src -g '!*.test.ts' -g '!*.testing.ts'
rg -n 'routingFor' _sandbox/sandbox/src -g '!*.test.ts' -g '!*.testing.ts'
rg -n 'routingFor' _sandbox/sandbox/src -g '*.test.ts'
```

Source filtering reduces fixture matches while locating the implementation; the covering tests explain the
behavior to preserve. Keep those tests beside their seams. Generated entry lists are
[slice-registry.ts](src/bootstrap/slices/slice-registry.ts) and [app-raw-routes.ts](src/app-raw-routes.ts);
[scripts/write-indexes.mjs](scripts/write-indexes.mjs) owns both. Environment settings start at
[env.config.ts](src/env.config.ts).

## Layout

The directories under `src/` are layered, lowest first, and a value import may only reach its own layer or a lower
one ([layers.json](layers.json), checked by `daemon-boundaries`). Above every layer sits the surface: the root files
(`app.ts`, `composition.ts`, `router.ts`, `main.ts`), every `*.routes.ts` and every `*.testing.ts`. Inside each unit
`subunits` lists (`agent/`, `conversations/`), each immediate subdirectory and the unit's root files are subunits, and a new
value import closing a cycle between two of them fails too (standing ones: `_tools/checks/baselines/daemon-subunits.json`).

<!-- >>> generated from layers.json: edit it there, then run node _tools/checks/layer-tables.mjs --fix -->
| Layer | Holds | Directories |
| --- | --- | --- |
| foundation | storage, ports and primitives every other layer stands on; they know no subsystem | `store/` `seams/` `http/` `offload/` `netd/` `fences/` `speech/` `areas/` `workload/` `safety/` `tunnel/` `image/` `retry/` |
| host | what the box itself offers: identity, secrets, files, git, processes, engines, the OS and its network | `auth/` `access/` `roles/` `secrets/` `guard/` `guardrails/` `git/` `workspace/` `derived/` `engines/` `terminal/` `processes/` `privacy/` `environment/` `peers/` `push/` `ports/` `exit/` `vpn/` `netdisk/` `app-state/` `usage/` `logs/` `rules/` `endpoints/` `system/` `activity/` `audit/` `org/` `undertakings/` |
| connections | what the owner connected: capabilities, browsers, devices, extensions, channels and published files | `capabilities/` `forge/` `browser/` `desktop/` `native-apps/` `webext/` `phones/` `hosts/` `wallet/` `sandboxes/` `runners/` `scaffold/` `extensions/` `panels/` `public/` `share/` `share-links/` `account-routing/` `s2s/` `definition/` |
| agent | the turn engine, its runtimes, conversations, transcripts and the code a turn runs | `agent/` `runtimes/` `conversations/` `sessions/` `execution/` |
| orchestration | what starts and steers turns on its own: automations, loops, workflows, CI ingestion, needs, settings, and what reconciles the connections hub | `automations/` `compliance/` `loops/` `workflows/` `ci/` `links/` `needs/` `alerts/` `approvals/` `product-usage/` `settings/` `portability/` `migrations/` `history/` `retention/` `hub/` |
| composition | boot wiring and whole-daemon self-checks, which import every layer and are imported by none | `bootstrap/` `invariants/` `harness/` |
| (none) | in no layer: the boundary check places no module here | `e2e/` `evals/` |
<!-- <<< end of generated layers.json -->

Beside `src/`, the image copies a few directories as they are: `bin/` (the command runners and asking CLIs),
`seed-skills/` (the skills baked into `/root/.claude/skills`), and `claude-policy/`, Claude Code's managed settings
and the policy mod they run first (`/etc/claude-code`, `/opt/intentic-claude-policy`). `src/` itself is not shipped:
the image runs `dist/`.

_(2026-12-21)_ A new sandbox opens empty. It used to be seeded with a demo site (`/work/site`), which the image baked and
every first boot copied and started: about 685 MB of image and 400 MB of memory, opened by 1 of 15 newcomers, and it
stood where the page that asks for the person's own project does. A sandbox seeded before then keeps its site, which
still starts through `.intentic/config/autostart.json` (`src/scaffold/autostart.ts`).

`golden/host-files.json` is not copied: it names every file the daemon and `ic` both touch across the container
boundary, with an example of each body the daemon defines, written by `src/system/host-files.test.ts` and read by
ic's own tests, so a rename on either side fails a test instead of a rollback.

The image sets `SHELL=/bin/bash` and `CLAUDE_CODE_SHELL=/bin/bash` for agent commands. tmux also parses command
strings with Bash, while `default-command zsh` keeps the person's interactive terminals in zsh. (2026-10-27: an agent
passed a file list as one argument under zsh because it expected Bash's field splitting. Setting a few zsh options
was rejected because it cannot make zsh implement Bash.) The image smoke probe checks both ordinary and login
shells, nested shell calls, and the interactive terminal's configuration before release tags move.

An enabled extension's commands (`contributes.bin`) resolve by name in a turn and in a person's terminal, from the
one inventory (`extensionBinDirsOf`), so a disabled or unapproved extension's are in neither. A turn gets the dirs on
its PATH (`agent/run/harness/turn-env.ts`). A terminal can't get them that way: tmux gives a new pane the PATH of the
client that made it, which for netd's terminals is the PATH netd started with. So the container's daemon keeps the dirs
in `/run/intentic/terminal/extension-path` (`capabilities/extension-inventory/terminal-path-sync.ts`, rewritten on
every move of the inventory), and the tmux server's `default-command` reads that file as each shell starts
(`terminal/tmux-server.ts`, set by `prepareTmuxServer`). (2026-12-08: `winapp` ran in turns but was "command not
found" in the owner's terminals.) A shell opened after an install or a toggle has the change; one already open keeps
the PATH it started with. A login shell or an ssh session doesn't go through the tmux line and doesn't get the dirs.

A slice's test fake sits beside its slice as `<slice>.testing.ts` (for example `auth/auth-slice.testing.ts`), along with the in-memory stores it holds. `harness/route-services.testing.ts` spreads those fakes into one `Services`, so a new service gets its fake in the slice it joins.

The asking CLIs (`capabilities`, `secrets`, `environment`, `grants`, `needs`, and the read-only `guardrails`) write errors to stdout.
A need verdict exits 0 when met, 1 when refused, or 3 while open; misuse, HTTP/transport failures,
unreadable answers and crashes exit 2 because no verdict was reached. `alerts` (docs/architecture/alerts.md) keeps
those and adds 4, for an alert whose time ran out.

```mermaid
flowchart LR
    editor["Editor<br/>web · desktop · mobile"] --> edge["Platform ingress edge"]
    edge -->|"tunnel"| netd["intentic-netd<br/>ports · TLS · tunnel"]
    peers["Devices · browser extension<br/>runners"] --> netd
    netd -->|"Unix socket"| daemon(["sandbox daemon"])
    daemon --> runtimes["Agent runtimes<br/>Claude Code · Codex · ACP"]
    runtimes --> worktrees["Worktrees<br/>one per conversation"]
    worktrees -->|"land"| work["/work repos"]
    daemon --> ext["Extension backend host<br/>and gateways"]
    daemon --> history["/history<br/>state · logs · git dirs"]
```

- It runs as the child of `intentic-netd` ([../netd](../netd)), which owns every port, the TLS certificate and
  the platform tunnel, and relays HTTP over a Unix socket. The daemon decides, netd binds.
- AI literacy confirmations live per member and notice version in `/history/member-ai-literacy.json`; member confirmation and maintainer listing use the settings routes. A Visitor chat's settings (the visitor-chat extension's) include the AI disclosure flag and optional wording.
- Two roots: `/work` is what agents edit; `/history` is the daemon's own (git dirs, worktrees, the conversation
  database, snapshots, logs) and sits outside `/work`.
  It is not out of an agent's reach: an unfenced agent runs as root in the default agent domain and can write it.
- The auth-root JSON stores for sandbox secrets, capability credentials, extension credentials, privacy tokens, the
  keyring files, and the sandbox-to-sandbox identity's key seeds and wake secrets are encrypted at rest when
  `INTENTIC_AT_REST_KEY_FILE` names a mounted key file, which `ic` mounts for every sandbox it sets up or recreates (one
  key per sandbox, kept in `~/.intentic/keys/` on the host; `INTENTIC_AT_REST=off` opts out). So is what each message in
  `/history/s2s.db` says, value by value (`s2s/store/s2s-db.ts`, re-sealed at boot after a rotation).
  `/health.atRestEncryption` reports whether this is active and names those stores (`AT_REST_STORES`), provider
  account files and `s2s.db`.
  Existing plain files are encrypted at boot; every write uses a fresh AES-256-GCM nonce. With no key configured, these
  files keep their original plain format.
- A command that named a stored secret runs from a file holding its value (`agent/tools/pane/command-file.ts`), which
  removes itself as its shell starts; one no shell opened is removed after 15 minutes. (2026-12-23) Until then a
  background job's, and that of a call that came back early, stayed in `/tmp` in the clear for a day with its output.
- A secret can live in a keyring on the owner's own computer (`intentic-keyring`, [../../_devices/keyring](../../_devices/keyring))
  instead: the sandbox holds a pointer to each entry shared with it (`secrets/device/`), resolves a `{{secret:NAME}}`
  reference to it like any stored name, and asks that computer for a value one use at a time, after the gates and the
  host guard, with a grant signed by its own keyring keys (public halves served at `GET /keyring/keys`). A released
  value is kept only to mask, and only for ten minutes, so every use asks again; an entry shared in `copy` mode is kept
  here as an ordinary secret, held to the host list its keyring gives it like a pointer is.
- An agent can ask by need instead of by name (`secrets/device/keyring-needs.ts`, `POST /secrets/want`, the `secrets
  want` CLI, `type_secret` with `for`): the need goes over the device link's `keyringNeed` to each online computer
  whose keyring is set up, most recently answered first. The first yes wins and that computer's shares are read at
  once, so the name resolves on the next use; an answer the person has not given yet (`pending`) ends the round and
  waits in Passwords on that computer; when nothing fits anywhere, the computer used last is asked again with its
  type-once box. Every need is kept in `keyring-needs.json` under the auth root, and a pending one turns allowed by
  itself when a later read of that computer lists an entry serving its place. `GET /secrets/wants`
  (`secrets/device/wants.routes.ts`) lists the ones still waiting, which the Secrets view draws under "Needs attention".
- The Secrets view groups `GET /secrets/inventory` by what each entry is for: the daemon joins a `group` onto every
  entry, worked out over the whole list by the contract's `policy/secrets/secret-groups.ts` (the demo daemon runs the
  same function), and an `about` saying how it came to be here. `secret-notes.json` in the auth root
  (`secrets/notes/secret-notes.ts`) keeps only what nothing else knows: a group a person picked (`POST /secrets/group`
  from the page) or an agent named (`--group` on `secrets ask`, `generate` and `import`, or `secrets group`), which an
  agent's call never replaces when a person made it, and the conversation, `--where` and `--link` a secret was stored
  with. Display only: no gate, guard or grant reads it, and an unreadable file costs the page its picks, never the list.
- Terminal capture (`secrets/device/terminal-capture.ts`, `secrets/device/prompt-capture.ts`): netd watches the sessions the person
  types into (`web-…`, never an agent's). When a password prompt is left without a newline and the pane's tty then has
  echo off, netd edits the next line as the tty does and tells this daemon `ToNode::HiddenLine` once, then drops it
  ([netd's term/hidden.rs](../netd/crates/netd/src/term/hidden.rs)). Here the prompt is judged again, so one-time
  codes are skipped. The value is then sealed to the inbox key of the most recently active computer whose keyring has
  remembering from sandboxes on, and sent with `keyringCapture`. The pane gets one dim "Saved … to Passwords on …" line.
- Phone rules (`phones/rules/`, `/phone-rules`; [phone-rules.md](../../docs/architecture/phone-rules.md)): what each paired
  phone holds its apps to by itself, kept in `phone-rules.json` under the auth root and sent whole under a number that
  only grows (`phone-policy.ts`). What the phone reports is drained as it connects and as it says it has something, kept
  in `phone-signals/<card>/`, and sent to automations as the `phone` source. An agent holds the `phones` tools
  (`phone-rules-tools.ts`) for a phone it is granted: it gives time and tightens rules as far as the manager's bounds
  say, counted here (`phone-time.ts`), and asks for the rest as a time request or a `phone-rules` need. `close_apps`
  closes apps once, from a minute until another, sent with both times so the phone holds it with nobody awake
  (`phone-closures.ts`). Accepting management opens the phone's whole card to the agent (`MANAGED_PHONE_SWITCHES`).
- Phone passwords (`phones/phone-passwords.routes.ts`, `/system/phones/passwords/*`): the Intentic Device app, as
  Android's autofill service, lists the owner's keyrings (online, locked, inbox key, whether remembering from the phone
  is on there, whether this phone is paired), pairs with one, sends what the person signed in with already sealed to
  that keyring's inbox key, and asks for a fill signed by its biometric-gated key. Each request carries the phone's own
  enrollment token, the one its socket presents, is held to 30 a minute per phone (fills to 10), and is relayed to the
  named computer over its device link; a keyring's refusal comes back as the body. Pairings the keyring said yes to are
  kept in `phone-pairings.json` on the history volume, only to answer `paired`.
- `mcp__secrets__type_secret` (`browser/tools/secrets-tools.ts`, `secret-typing.ts`) types a secret without the agent
  seeing it into whichever of these the turn mounted: a sandbox browser's page, the sandbox's desktop (xdotool reading
  the value on stdin, only into a program on the secret's list), the focused window on one of the owner's computers or
  an app on a phone attached to one (typed by that computer's keyring, which checks the window), and a page in the
  owner's own browser (a one-time ticket the extension redeems at `POST /system/webext/secret`).
- A reference in a tool call's arguments to an MCP card's server resolves at the MCP door
  (`capabilities/mcp-oauth/mcp-remote.ts`, `resolveCallSecrets` in `secrets/secret-access.ts`), gated as a request to
  the card's host (lane `mcp`), and the server's answer is masked back on the way to the agent; the daemon's own
  servers leave a reference as text.
- Files cross between the owner's own browser and the artifacts shelf through two doors on the extension's token
  (`browser/cast/media-shelf.ts`, `webext/file-tickets.ts`): `POST /system/webext/media` stores what the agent saved from a page
  (`save_media`, or a download its click started) under `.intentic/records/artifacts/chrome/` with a sanitized name, at
  most 50 MB; `POST /system/webext/file` hands one shelf file to the browser for `upload_file`, only for a one-time
  ticket the daemon adds to that call on its way to the browser, after checking the file's real path is on the shelf.
- A page sent from Intentic Browser opens in the sandbox's own browser at `POST /system/webext/page` (2026-12-22,
  `webext/page-open.ts`), on that browser's token: an address, and the site's cookies only where the person sent their
  sign-in along. The cookies are set before the page loads and are kept in no account.
- An extension's agent tools act within the turn calling them (`extensions/turn/tool-grants.ts`, `tool-turn-doors.ts`,
  2026-11-26): the MCP door tells each call what the turn holds and mints it a ticket, which opens the turn's own
  browser router for an account it holds, on that account's sites only (`turn-browser.ts`), the owner's browser it
  holds through the webext door, and a background job on the daemon's job files and lanes (`daemon-jobs.ts`,
  `job-lanes.ts`), its work done in the extension's backend ([extensions.md](../../docs/architecture/extensions.md)).
  A file chooser or a dialog the page waits on stops @playwright/mcp running anything but the tool that answers it, so
  the browser door lets `browser_file_upload` or `browser_handle_dialog` answer one only when the extension's own
  previous call opened it on the account's sites, without reading the page first. The owner's-browser door answers its
  status at once and its JSON when the browser does, a space on the events' beat between, since the backend host's
  Node fetch gives up on headers after five minutes and a ChatGPT image there takes nine. The ChatGPT kit
  ([chatgpt](../../_extensions/chatgpt)) is their first consumer; until 2026-11-26 the `browser` router listed its
  three tools itself and this door ran its owner's-browser images as jobs.
- The audit trail (`audit/`, `/history/audit/`): who changed a setting, a member, an area, a secret's gate or a policy,
  who signed in, what was exported or deleted, and with `settings.audit.recordReads` who opened what. One middleware
  records by contract route name (`audit/audit-http.ts`); another module calls `services.audit.record({ actor, action,
  target?, details? })`, which never waits and never throws. Records are hash-chained in monthly files, pruned by
  `settings.audit.retentionDays` behind a checkpoint, and forwarded to `settings.audit.forwardUrl` from a persisted
  cursor. The chain shows tampering; only the forwarded copy is out of the agent's reach.
- The machine that runs a sandbox is a sign-in of its own (`auth/host/host-session.ts`, 2026-10-16), so the desktop
  app and Intentic OS open their own sandboxes with no network. `ic sandbox session <slug>` runs
  `node /opt/sandbox/dist/auth/host/host-session-cli.js` through `docker exec`, as root: it reads the 0600 session secret and the
  owner file and prints an ordinary daemon session for the BOUND owner, proven by `host`. The trust model: whoever can
  `docker exec` into the container is root over it already, so the session adds nothing they lack; there is no HTTP
  route that mints one, and an agent in the unprivileged domain cannot read either file; a sandbox nobody has bound
  refuses (the first binding still takes a real sign-in with the connect token); every request is still authorized
  against the owner file and roster, so a new owner or "sign out everywhere" (which re-keys the secret) ends it; a
  `host` proof meets the require-passkey policy, as root over the box would anyway, but stands only on a request
  netd marked as arriving on the loopback port (`auth/proofs/listener.ts`; `BOUND_TO_LISTENER` in `auth/proofs/proof-methods.ts`),
  never over the tunnel, and lasts a week rather than a month, since its token is kept on the machine's disk. Each
  mint is an `auth.sign_in` record with `methods: ["host"]`: the trail has one writer, so the script leaves a note in `/history/audit/inbox/`
  that the audit service records and deletes the moment it lands (a watch on the inbox, `audit/audit-service.ts`). The platform's own id for the sandbox's row, which its announce answers,
  is kept in `/history/platform-row.json` for the same reader (`store/platform-row.ts`), and so is the sandbox's name
  and logo in `/history/presentation.json` (below).
- (2026-11-24) **A machine agent asks for proof before it sends a credential to the loopback port.** `GET /health`
  with `?proof=<challenge>&proofKey=<key>` answers `proof`, an HMAC of this sandbox's id and the challenge keyed with
  the digest an enrollment keeps (of either token a computer may hold, `hosts/enrollment/file-access.ts` `proveInstall`), only on a
  request netd marked as arriving on the loopback port, so a stranger holding the port cannot borrow the answer through
  the tunnel (`system/boot/health.routes.ts`, the shared half in sandbox-contract's
  `protocol/doors/loopback-proof.ts`). Before it, any listener that echoed the id was handed the link token.
- On the loopback port, and only there, CORS also admits the desktop app's bundled page (`tauri://localhost`,
  `http://tauri.localhost`): netd marks a request that arrived on that port (`x-intentic-listener: loopback`, stripped
  from anything arriving from outside), so no sandbox needs recreating with a wider `WEB_ORIGIN`
  (`auth/browser-origins.ts`). CORS decides which page may read an answer; the bearer is still the boundary.
  `GET /agents/attention` (the owner's only) counts what needs the owner and what is working by the board's own rules
  (sandbox-contract `models/board/places.ts`), for the desktop app's status bar and `ic sandbox attention`.
- Routes that hand out a conversation's words by id (`/activity`, `/fleet`, `/loops`, `/share`, `/privacy/log`, held
  wakes, `/sessions`, `/children`, `/needs/mine`) answer someone below maintainer only for conversations the roster
  shows them (`auth/scope/conversation-reader.ts`). _(2026-10-13) They answered every member alike._
- A history snapshot leaves out any file over 32 MiB (`history/large-files.ts`). A restore neither brings such a file
  back nor deletes it. _(2026-10-09) Snapshots had no size limit: a 30 GB folder of films dropped into `/work` was
  hashed and stored a second time on `/history`._
- Routes are declared in `@intentic/sandbox-contract`, implemented in `*.routes.ts` and assembled in `src/router.ts`.
  `/events` pushes file, git and fleet changes to the browser. The shared tree's watcher covers `/work` alone; a
  conversation's own checkout is watched one folder at a time, for as long as a reader with a file of it open renews a
  60-second lease (`workspace.followCheckout`, `workspace/watch/checkout-follow.ts`, at most 64 folders), and its
  changes go out as `checkoutChanged` to readers who may see that conversation.
- `GET /system/mux` (`http/stream-mux/`, 2026-12-15) is one WebSocket per editor window that reaches the daemon over
  HTTP/1.1, where the browser's six connections per host ran out. Each channel on it is one call: the daemon builds it
  as a `Request` and runs it through `app.fetch`, so auth, scope checks and replay are the HTTP route's own, and frames
  the answer back. It carries `/events`, `/agent/attach` and the ordinary JSON routes. A door, a `bulk` transfer,
  netd's own routes, any other stream and a route it does not know are answered 421 with `x-intentic-mux: refused`, and
  the editor sends those over HTTP. The upgrade itself is a door that checks only the Origin; each call carries its
  own bearer. A socket buffering more than 1 MiB stops reading its channels' bodies until it drains, and one full for
  30 seconds is closed. netd relays the upgrade to Node as it does any other.
- It registers with the platform at boot (`system/boot/announce.ts`), then announces again about once an hour
  (jittered by a tenth) as its heartbeat, naming which copy it is: `instance` (netd's `INTENTIC_INSTANCE`, else an
  id minted once per process), `host` (`HOST_LABEL`) and `os` (`HOST_ENV`, else `HOST_PLATFORM`). (2026-10-05) It
  went quiet once accepted, so the platform's last-seen time was its registration. A refusal or an
  unreachable platform is retried for as long as the daemon runs, every few seconds for ten minutes and every five
  minutes after; only a deletion record (410) ends it. `/health`'s `announce` says which no it got (`reason`: `unknown`
  or `deleted`) and which database took it (`identity`). The owner's Reconnect (`POST /platform/relink`,
  `system/boot/relink.routes.ts`) registers at once, first having a platform with no record of the sandbox adopt it
  with the ticket the owner's browser got and the grant the daemon holds. A browser opening the sandbox's own address
  is sent to the app's `/open` on it (`GET /`, `system/boot/open-in-app.ts`). (2026-10-02) It used to give up after
  ten minutes and wait for a restart, which nobody knew to do while the platform said the sandbox did not exist.
- (2026-12-18) **The sandbox's own address still opens an editor when the platform is down.** The image carries a copy
  of the editor (the desktop app's sandbox face, built by its `build:copy` into `/opt/intentic-editor-copy`,
  `EDITOR_COPY_DIR`), which the daemon serves to anyone at `GET /editor/` (`system/editor-copy/editor-copy.ts`): the folder
  only, no hidden files, no listing, hashed assets immutable, the page unframable. `GET /` sends a browser there instead
  of to the app's `/open` when the app does not answer (a 5xx, the edge's 530, a timeout; asked once per 30 s whatever
  the traffic). The page holds no session until one is handed to it in its fragment: `ic sandbox open` mints the owner's
  on this computer's loopback port, and the app's outage screen carries over the session a browser already had. An
  image without the copy, or a local daemon, keeps the old redirect.
- (2026-12-18) **A sandbox on another computer, with no session and no passkey on this device.** `ic sandbox code` on the
  computer that runs it has the daemon make a one-time sign-in code over that machine's own session
  (`POST /system/session/codes`, which takes a `host` session alone, `auth/host/sign-in-code.ts`), and the owner types it
  into the copy's page on any other device (`POST /system/session/code`), which becomes the owner's session there,
  proven `host-code` (passes the require-passkey policy, as the machine's word does). Ten characters (50 bits), ten
  minutes, once; held only in memory, as a digest; tries are throttled for everyone at once (ten, then one every six
  seconds). Audited as `auth.sign_in_code` and `auth.sign_in`. The device reaches the sandbox through its public address,
  or, with the edge down too, through `ic sandbox code --lan`: a door on that computer's LAN address, open while the
  command runs, that forwards to the loopback port and marks every request `x-intentic-lan-door`. Such a request is no
  loopback request: netd stamps no listener on it, and `auth/proofs/listener.ts` believes none, so a `host` session,
  the desktop bundle's origin and the loopback proof stay the machine's own; the copy it serves opens its socket from
  the door's address (`auth/browser-origins.ts`).
- (2026-11-26) The first turn a person started here that finished without failing is recorded once, in
  `/history/first-turn.json` (`system/activation/first-turn.ts`), and every announce carries it as `firstTurnAt`: the
  platform's funnel counts it as the sandbox's activation, since a daemon announcing says only that a container came
  up. It counts a `run.settled` spoken by a signed-in person, in their own words (no errand), with no failure and not
  stopped, so not a program's token, an automation, a carry-on, a child's or a peer's turn; a re-run of their request
  after a failure keeps them as its speaker and counts. Recording it announces at once while registered
  (`announcer.nudge`) rather than at the next heartbeat. It does not travel in a bundle: the target records its own.
- (2026-12-15) While `productAnalytics` is on and the sandbox is registered, it sends the platform a usage summary of
  each finished UTC day it has not sent yet (`POST /sandbox/usage`, `product-usage/usage-report.ts`; the shape is
  api-contract's `usage-schemas.ts`), which the platform forwards to PostHog. A pass rides every announce the platform
  accepts (the announcer's `onAccepted`: the boot's registration and the hourly heartbeat), so it adds no timer. Counts only, keyed by names
  Intentic defines: agent turns by runtime, harness, provider, outcome and who started them; calls to first-party
  extensions per declared route, and which are on; loads of the skills the image and first-party extensions ship;
  automation runs by trigger kind and outcome; the Approvals queue's items filed, approved, rejected, done, failed and
  waiting, by kind; hook sets and held wakes decided; connections by kind. Whatever an owner named (a workspace or
  third-party extension, a workspace skill, an automation) counts only in an `other` total. A first-party extension
  is one published by `intentic` that is built in, or installed from an Intentic repository and sitting untouched at
  its pinned commit (`product-usage/first-party.ts`), since a workspace manifest is the owner's to write. What no other
  store keeps (approval decisions and removals, hook sets, held wakes, automation runs, extension calls per route) is
  tallied per day in `/history/product-usage.json` for eight days; the rest is read from the turns ledger, the skill
  loads, the queue and the automations as the day is assembled. A day with nothing in it is not sent. The first pass
  a sandbox ever makes only marks today as reached, and so does every pass that finds the switch off (switching it
  off runs one at once), so a day it was off on is never sent. An unregistered sandbox sends nothing and marks
  nothing. A 429 or 5xx is tried again at the next pass; any other refusal drops that day.
- (2026-11-09) The sandbox keeps a copy of the name and logo the platform holds for it, so a client that reaches it
  while the platform is down still shows them (`system/presentation/presentation-mirror.ts`). It lives in
  `/history/presentation.json` as `{ name, image?, digest?, at }` (`system/presentation/presentation-store.ts`, a plain file `ic` reads like
  `platform-row.json`). An accepted announce carries `presentationDigest`, and the daemon asks the platform's
  `presentation` route again only when that differs from its copy's digest. It also keeps what an export's ask hears
  and what an adoption the platform took sent. Only the platform's own 200 changes the copy; an unreachable or refusing
  platform never removes it. `GET /system/presentation` reads it (any member, not a guest; never on `/info`, which is
  read often while a logo is up to 150 KB), and `POST /system/presentation/refresh` asks the platform now, answering
  the copy held with `refreshed: false` when it cannot. The newest identity key an announce taught is kept in
  `/history/platform-identity-key.pem` and read at boot when `PLATFORM_IDENTITY_KEY` is unset, so a daemon restarted
  during an outage still verifies email-code sign-ins (`auth/platform/platform-identity-key.ts`). (2026-12-01) Its
  hsig/1 twin (`identityKeyPq`, `PLATFORM_IDENTITY_KEY_PQ` on a hosted machine) is kept the same way in
  `/history/platform-identity-key-pq.txt` and verifies the platform's hybrid assertion and pass (`pa2`, `sp2`); a hosted
  machine's `PLATFORM_PUBLIC_KEY_PQ` verifies the hybrid owner ticket (`ot2`). Every announce names those it verifies
  (`tokens`), and once an announce answer has handed the daemon the twin (or the file says one did), the classical
  `pa1`, `sp1` and, where it holds the ticket key, `ot1` are refused: rule 5 of
  [cryptography.md](../../docs/architecture/cryptography.md), decided in one place
  (`auth/platform/platform-hybrid-key.ts` `refusesClassical`).
- (2026-11-03) A run on one of the owner's computers (`bin/devices run`, the Run dialog's Run on <device>) builds
  in the owner's own tree, the tree every land writes into, so while its build runs it holds that repository's lands
  (`hosts/runs/run-builds.ts`): a land into it waits (`conversations/land/turn-landing.ts` and `land-by-hand.ts` call
  `waitForRunBuilds`, and the conversation's activity says which run it waits for) and goes ahead when the build ends.
  The command renews the hold every 20 s; one not renewed for a minute, or held for 30 minutes, lapses, so a hung or
  killed build never holds lands for good. An isolated conversation's build is in its own checkout and holds nothing.
  The command reads the tree before and after its build and says when it moved anyway (a land already writing, the
  owner's own edits). Each run keeps the commit and uncommitted-path count it was built from (`builtFrom`), who started
  it and the lands since, which the Run dialog shows as "Built from abc1234 · 3 lands since". (2026-11-02, in the
  owner's shinobi workspace: a build read half-old, half-new source while agents landed, 13 failed calls in 11
  minutes.) A stop says who made it (the dialog's Stop, Run again, Ctrl+C, `devices stop` or `app_stop` from a named
  conversation, stamped on an agent's app_stop in `hosts/host-call-route.ts`), and from an agent's shell `devices run`
  refuses to replace a run of the target that its conversation did not start unless it is passed `--replace`. The
  ports list names the conversation and job behind every agent's port (`agent/tools/jobs/port-owners.ts`), which
  `devices ports` prints and the desktop mirror reads to leave an agent's own server off the owner's localhost.
- (2026-11-17) `devices copy <from> <to>` (`bin/devices`) copies a file or a folder between an agent's shell and a path
  on one of the owner's computers, either way; one side is written `<device>:<path>`. The CLI reads and writes the
  bytes in the shell's own view of `/work`, and `hosts/device-files.routes.ts` (`POST` and `GET
  /devices/{name}/files`) relays them over the device link in 2 MiB `copyFile` chunks, so nothing passes through the
  model. Like `devices push` it is held to the computers the conversation's turn mounts, and the computer holds each
  chunk to its folders and, for a copy onto it, its "Create and change files" switch. A copy onto a computer probes
  first, so a refusal arrives before any bytes are sent. A copy off one streams to the CLI, and the daemon checks it
  against the computer's sha256 before it passes on the last piece. Each chunk waits up to two minutes, and packing or
  unpacking a folder up to ten. (In the shinobi-society audit, agents moved a 12 MB tarball with `docker cp` through
  rog's `run_command`.)
- (2026-11-19) `devices exec <device> [--in wsl] [--fetch <path>] -- <command>` (`bin/devices-exec.mjs`, also `gpu-run --on
  <device>`) runs a command on one of the owner's computers in a mirror of the shell's checkout kept there. It mirrors
  what git tracks plus untracked files it does not ignore, sends only the files whose sha256 changed since its last run
  (a manifest per mirror under `~/.cache/intentic/device-mirrors`), and the computer unpacks them with fresh
  modification times, so an incremental build rebuilds them. It deletes there what was deleted here. It carries a
  stage folder over `/devices/{name}/files` and starts the computer's own script (`bin/devices-exec-scripts.mjs`:
  PowerShell on Windows, a login `sh` on Linux, macOS or through `wsl.exe` in a distro) with the command on its
  command line, where the computer's switches judge it. It streams the output over `/devices/{name}/apps/{id}/output`
  and copies `--fetch` paths home. `GET /devices/{name}/facts` (`hosts/device-door.routes.ts`) tells it the OS, home,
  allowed folders and WSL distros. The mirror keeps a generation mark: a mirror changed or lost there, or a manifest
  lost here, shows as a mismatch, and the run sends everything again. Runs on one computer go one at a time (a lock per
  device here, and the computer's own run list), and a program the command needs that is missing there is named before
  anything runs. (In the shinobi-society audit, one agent copied 208 MB to a laptop and built for 9 minutes by hand, and
  another spent 25 calls and 17 minutes of `app_status` on 5 rounds, touching LastWriteTime so cargo would rebuild.)
- (2026-11-19) The Deployments board reads, drives and deploys Docker compose stacks on the owner's computers with no
  Komodo in between (`hosts/stacks/device-stacks.ts`, `/system/devices/{id}/stacks…`). The daemon only relays to the
  machine's own stack tools, which check its switches, so a refusal arrives in the machine's words. A deploy carries a
  repository's last commit, never its uncommitted edits: `git archive` packs it to disk (`hosts/stacks/device-stack-bundle.ts`,
  512 MiB at most), it travels into the machine's staging the way `devices push` does (`hosts/runs/device-staging.ts`), and
  the machine brings it up with `--build`. These handlers hold no bearer gate, since the board's backend calls with its
  extension token, admitted by the routes its manifest declares; a person still meets their maintainer floor.
- Under `/system/devices/{id}/stacks/{name}`, the GET routes `stats`, `config`, `files`, `file` and `diff` relay to
  `stack_inspect`. They share the maintainer floor of `logs` and return 409 with update instructions when the agent
  lacks `stacks-inspect`. The computer checks the owner, resolves `service` for the last three routes and treats
  `path` on `files` and `file` as an absolute container path. The daemon receives only variable names from `.env`.
- (2026-11-25) Managed stacks are the Deployments extension's (`extensions/deployments`: its stacks manifest, queue,
  history, rollback, promotion, CI and registry triggers, monitor). The core keeps only what an extension cannot do for
  itself, each a route the extension declares: a managed deploy (`hosts/stacks/managed-deploy.ts`,
  `POST /system/devices/{id}/stacks/{name}/deploy-managed`) fills the `{{secret:NAME}}` references in the stack's `.env`
  and registry passwords from the sandbox's own secret store (`managed-render.ts`), only for the names the owner granted
  that stack from that repository on that computer (`secrets/stack-grants/stack-grants.ts`: `stack-grants.json` in the auth root,
  never in a bundle; asked on a `deploy` card with `secrets grant-stack`, given and taken back by a person with the
  Secrets right on `/stack-grants`), packs the commit, carries it and relays `deploy_stack` to an agent advertising
  `stacks-managed`. Its answer names the secrets and a keyed mark of each value (`secrets/marks/secret-marks.ts`, the
  same marks `POST /secrets/marks` answers), never a value, and what the machine printed has every value put back as its
  reference. It answers by status: 400, 403, 409 or 412 when nothing reached the stack (the ungranted names in the
  403's words), 422 when the machine said the deploy failed, 502 when the link dropped. `GET /ci/feed` streams what the
  forges said as Server-Sent Events (`ci/feed/ci-feed.ts`): every run that ended (`ci/events.ts` `dispatchCiRun`, the
  poller's too) and every job that ended (`ci/webhook.routes.ts`), so a stack deploys the moment the job publishing its
  images passes. `POST /ci/deployments` tells the repository's forge of a deploy with the token CI already uses
  (`forge/forge-deployments.ts`: a GitHub Deployment and its statuses, a GitLab `deploy/<environment>` commit status), and
  `GET /system/devices/{id}/host-stats` relays the machine's `host_stats`. `secrets import NAME --stdin` moves a value in
  from where it lives now without it passing through the chat, under a new name only. (The engine was first built here,
  in `deploys/`, and moved out the same day: deploy policy is an installable extension's,
  docs/architecture/core-and-extensions.md.)
- (2026-11-24) The Pipelines view reads and drives the self-hosted GitHub Actions runners on the owner's computers
  (`hosts/ci-fleet/device-ci-fleet.ts`, `/system/devices/{id}/ci-runners…`, routes in the contract's
  `device-ci-runners.contract.ts`): list, start, stop, drain, restart, logs, register and remove, relayed to the
  machine's `ci_runner*` tools as the stack routes are (`hosts/devices/device-tool-relay.ts` is both relays' one way to
  a machine), gated the same way. Registering and removing take a token GitHub mints for the repository; the daemon mints
  it through the workspace's GitHub connection for that one call and never keeps or logs it (`ci/fleet/runner-registration.ts`, `forge/github.ts`),
  so a connection without admin on the repository is refused saying so. When main's CI fails on the fleet, the notice
  names the computer that has the runner and its unit's state there (`hosts/ci-fleet/runner-whereabouts.ts`), asked of the
  connected computers that read their runners, a few seconds at most and remembered for three minutes; one that does
  not answer leaves the hostname the job's log named.
- (2026-12-09) A computer that goes away and stays away is told to the owner (`hosts/away/computer-away.ts`). On 12-08
  Intentic was removed from jurek, which ran the Windows CI runner, and for 27 hours the only trace was a log line. The
  hub tells its watchers of every connect, drop, revoke and rename (`PeerHub.watch`), and the watch follows each
  computer's native side (a WSL distro asleep beside a live Windows is no absence):
  - A computer that says it is leaving (`POST /system/hosts/leaving`, on its own link token, sent by
    `intentic-machine uninstall` and so by `ic uninstall` just before it unlinks) is told at once: "jurek was uninstalled",
    with what started it, as the computer said it.
  - One whose socket dropped and that stays away 18 hours is told once. Eighteen hours stays quiet through a blip or a
    reboot (minutes), a Windows update (under an hour) and a laptop shut for the night (8 to 16 hours), and still says a
    computer gone for good the same day; jurek would have been told at hour 18. A laptop shut all weekend is told once.
  - Both clear the moment it connects again: the push is replaced where it showed (`PushSender.withdraw`) and the row
    goes. A computer revoked, or no longer enrolled when its time runs out, is dropped without a word.
  The owner hears it as a push to the operators (`notify` for an uninstall, `notifyIfAway` for an absence) and as a
  `needs` row in the editor's attention list, read off the hosts roster's `away` (`GET /system/hosts`, `HostSummary.away`).
  What it knows is kept in `/history/computers-away.json`, so a restart neither forgets nor repeats what was told; a
  computer that was connected when the sandbox stopped and never came back counts as away from the restart, and nothing
  kept is told in the first ten minutes after one, while computers redial. The deployments board still logs an
  unreachable computer once a minute.
- (2026-12-22) A computer whose CI disk nobody is keeping is told to the owner (`hosts/ci-disk/ci-disk-watch.ts`).
  omen's C: filled for the fourth time after thirteen days in which nothing cleaned it, and the first word of it was
  every runner stopping. A computer that hosts runners now answers each heartbeat with how that drive stands and when its
  upkeep last reported (`ciDisk`, contract `schemas/ci-disk.ts`), and every five minutes the watch reads the last
  heartbeat. It tells five things apart: nothing keeps the disk, the upkeep stopped, it fails, it runs and the drive
  stays short, the runners are held down. Each is told once its grace is over (at once to an hour), again when it turns
  into a worse one and once a day while it stands, as a push to the operators and as a `needs` row
  (`HostSummary.ciDisk`), and it clears when a heartbeat says it is over. When each comes, and what the upkeep does:
  [ci-runner.md](../../docs/ops/ci-runner.md#when-the-upkeep-is-not-enough).
- (2026-11-20) A person's remote screen and terminals on the owner's computers (`hosts/remote/`, the `remote.*`
  procedures under `/system/devices/{device}/remote…`). The computer's `intentic-remoted` serves both and dials the
  sandbox's netd itself, so no picture or keystroke crosses this daemon: it decides who may (Full access only, the owner
  or a maintainer; a member below it is refused, since a live screen shows whatever the owner has open), starts remoted
  through the machine agent on the first open (`remoteStart`, in `remote-device.ts`, the one module that speaks to the
  agent about it), registers the uplink's
  token digest with netd (`netd-uplinks.ts`), asks remoted's control routes on the socket netd serves per device
  (`remoted-control.ts`), and mints castd-format tokens naming `media/<session>` or `terminal/<session>` under a key
  per device. The uplink token and that key live in `remote-keys/<device>.json` on the history volume (0600, 2026-12-08;
  moved there from `/run/intentic/remote/`, which a container restart empties), so a restarted daemon keeps the uplink
  netd held across the restart and the tokens it handed out, and after a container restart registers every device's
  same token with the new netd on its first report, letting remoted's next dial back in without anyone opening a screen. Every open and close is in the audit log
  (`device.remote.*`), a revocation drops every remoted's viewers as it drops castd's, and a computer that goes away
  has its uplink withdrawn within 30 s. The STUN server a screen's peer connection uses is Cloudflare's public one
  (`DEFAULT_REMOTE_ICE_SERVERS`; no longer a setting, 2026-12-19). Each connection is served by its own agent's remoted
  (`remote-environments.ts`): a WSL distro with an agent of its own opens native Linux shells through its own Linux
  remoted and shows no screen, the screen being the Windows side's; remoted's own `native` reads as the PC's name for the
  environment (`wsl:<distro>` there), and the Windows side leaves out and refuses a distro that has its own connection.
  `remote.openTerminal` also accepts a Docker `container` name in place of `shell`. The sandbox says it understands
  this field in `remote.status` (`acceptsContainer`) and checks the running remoted's `GET /info` for the
  `container-terminal` feature, including after a cold start. A missing feature stops the open before any terminal
  request reaches the computer. The audit entry names the container.
  A Windows computer's lock screen and administrator prompts need remoted's own Windows service there:
  `remote.service` reads whether it is set up and current, for any member (it shows nothing of the screen), and
  `remote.changeService` sets it up, updates or removes it for Full access alone, through the agent's `remoteService`
  on an agent advertising `remote-service`; the call waits on the UAC prompt the person at the computer answers, and
  each change is audited (`device.remote.service.*`) however it ended.
  (2026-12-06) Whether a person away can still reach the computer is the agent's `DeviceFacts.reach`
  (`schemas/host-reach.ts`); `remote.fixReach` (`remote-reach.ts`, Full access alone) changes the settings it names: it
  asks the agent's `reachPlan`, signs an administrator grant over the plan's exact command, so the lock-screen service
  runs it with no prompt, and hands that grant and, for automatic sign-in, the Windows password to `reachFix`. The
  password is never recorded: the audit entry (`device.remote.reach.fix`) holds the checks and their outcomes, and an
  error that could carry it is replaced by a fixed sentence.
  `remote-terminal-netd.integration.test.ts` runs a terminal end to end on the real netd and remoted.
- (2026-12-02) What the owner's computers lend this sandbox natively (`hosts/lent/`, contract
  `schemas/host-capabilities.ts`, the rules in [topology](../../docs/architecture/topology.md#trust-model)): the GPU of
  the computer it runs on (`container`, through `gpu-run`), and each computer's screen, sound, microphone and cameras
  (`device-link`, through remoted). `bin/host-capabilities [--all] [--json]` (`GET /host-capabilities`,
  `lent.routes.ts`) lists them per computer from facts already held (hub connections and features, card switches,
  `gpuHere`), each not lent with why and its `capabilities request` command; the devices guidance names it.
  `hosts/audio/audio-netd.integration.test.ts` runs a computer's sound end to end on the real netd and remoted.
- (2026-12-01) The sandbox hears the owner's computers (`hosts/audio/`, contract `schemas/audio.ts` and
  `schemas/device-audio.ts`). The computer's `intentic-remoted` captures what it plays, its microphone or one program's
  sound (`rog:output`, `rog:mic`, `rog:app:4120`), or one output or microphone by name whatever the default
  (`rog:output:<endpoint>`, `rog:mic:<endpoint>`, 2026-12-02, listed with the default marked), and serves it as `GET /audio/stream` on the uplink it already holds, held to the card's "Hear what this computer
  plays" and "Hear its microphone" switches, which remoted enforces. netd splices the daemon's device socket byte for
  byte with no deadline, so a stream lasts as long as both ends keep it. The daemon's half:
  `remoted-audio.ts` reads the listing and the frames (`device-audio-frames.ts`; a body cut without an `end`, or quiet
  for 5 s while not paused, is `lost`). `audio-broker.ts` (`Services.audio`: `sources()`, `open()`, `subscribe()`) lists
  every device's sources granted or not, from remoted where its uplink is up and from the card otherwise, without waking
  a laptop. A source that cannot be heard names its switch by its card label. The broker opens one device stream per
  source, shared by every reader (`audio-stream.ts`), and holds remoted up for it with no person viewing
  (`remote-access.ts` `holdAudio`, only on an agent advertising `audio`). A dropped stream is reopened with backoff
  while readers remain, and they read a `gap` for the hole. The last reader closing closes the stream on the computer at
  once, and each stream is audited as it opens and closes (`device.audio.stream.*`: source, conversations, duration;
  never sound). Each reader has its own bounded queue that drops its oldest sound, and its own Opus decoder
  (`audio-reader.ts`), with silence the computer did not send filled in real time unless it asks to skip it.
  `bin/host-audio` (`sources`, `record`, `status`; routes in `audio.routes.ts`) records WAV, raw PCM or Ogg Opus that
  re-muxes the computer's own packets (`audio-formats.ts`). While a source is granted, `pulse/audio-pulse.ts` runs a
  PulseAudio server of its own on `/run/intentic/audio/pulse.sock`, offering each source as a pipe source (`rog.output`,
  `rog.mic.<endpoint>`, `rog.app-4120`). Agent commands get `PULSE_SERVER` only while that server runs (`agent-terminals.ts`). A pipe source
  nobody writes gives a recorder nothing, so a broker reader is taken only while `pactl list short source-outputs`
  shows a recorder, and let go about a second after the last one leaves. The default source is a null source, so a
  program that records "the microphone" never reaches a computer. A whole-workspace jail does not see the audio
  socket (`turn-sandbox.ts` binds a fixed list of `/run/intentic` paths).
  (2026-12-07) The same server runs while the screen of the computer the sandbox is on plays its sound, granted source or
  not: the host makes a FIFO at `/run/intentic/screen/sound` on Intentic OS (ic's `os/screen/sound.rs`) and at
  `/run/intentic/screen-sound/sound` on a Windows PC (the engine's keeper), and `pulse/audio-pulse.ts`
  loads a `module-pipe-sink` on it, `intentic_screen`, raw s16le 48 kHz stereo on the system clock, so it drops what
  the FIFO cannot take rather than wait for the host. `module-suspend-on-idle` (1 s) comes with it, so an idle sink
  writes nothing and the host's stream ends. The folder is watched, with no timer, and a FIFO made anew gets the
  sink again; the FIFO gone takes the sink away, and the server too once no source is granted. `on-screen` sets
  `PULSE_SERVER` and `PULSE_SINK=intentic_screen` for the app it starts while the FIFO and the server are there; the
  default sink stays the discarding one, so other commands stay silent. `/audio/status` names the sink as
  `pulse.screenSink`. `audio-pulse.integration.test.ts` checks the sink on a real PulseAudio.
  Listening sessions (`listening.ts`, `Services.listening`) transcribe a source for agents and the editor. A session
  takes a broker reader at 16 kHz mono that skips silence, feeds `@intentic/speech/listen` its sound and a tick as
  time passes (so a phrase closes when the sound stops), and appends final segments, gaps (reconnect, pause, overrun)
  and notes to `.intentic/records/listening/<id>/transcript.jsonl` (`listening-store.ts`, beside `session.json`).
  Partials stay in memory for a reader that asks. `read` long-polls up to a minute for the next final. A session stops
  when asked, at `endsAt` (the shorter of its `maxMinutes` and `AUDIO_MAX_LISTEN_MINUTES`, 240), when its source is revoked,
  when the stream is lost for good, or when transcription fails for good. At most four run at once, one per source.
  Nothing resumes one across a restart: the boot marks a session left running as stopped (`error`, with a note).
  `record: true` adds a second reader of the device's own Opus packets, muxed into `recording.ogg`. With
  the retention sweep removes the recording `AUDIO_KEEP_RECORDINGS_DAYS` (7) days after the session stopped. The whole folder follows `retention.transcriptDays`. Each start and stop is audited
  (`audio.listen.*`: who, source, duration, recorded or not). `wakeOn` (`listening-wake.ts`) continues the starting
  conversation through `deliverWake` when a final segment holds the phrase (case-insensitive, whole words, any spacing
  or punctuation between them). The wake quotes that segment and the two before it as outside content
  (`audio:<ref>`), one message id per segment, at most once per 30 s per session. Agents reach all of it through the
  `audio` MCP server (`audio-tools.ts`: `sources`, `listen`, `transcript`, `stop`, `sessions`), which is reserved as
  outside content and mounted by `harness-servers.ts` and `daemon-servers.ts` (`audioServerFor`). It is mounted only
  where a granted device card's held facts advertise `audio`, with no round trip. Its guidance paragraph
  (`agent/prompt/guidance/host-audio.ts`) rides the same turns. The editor's procedures are `audio.sources`,
  `audio.sessions`, `audio.start` (a person at maintainer or above), `audio.stop` (any viewer) and the `audio.watch`
  stream (`audio-sessions.routes.ts`).
- (2026-12-02) The sandbox sees through the owner's computers' cameras and drives their controls (`hosts/camera/`,
  contract `schemas/camera.ts`, `schemas/device-camera.ts`, `schemas/camera-sessions.ts`). remoted opens a camera on the
  computer only while something here reads it and serves `/camera/list|stream|snapshot|controls` on its uplink, held to
  the card's "See through its cameras" (`seeCamera`). The daemon's half, built as audio's is: `remoted-camera.ts` on
  netd's device socket (`device-camera-frames.ts`, held to the contract's test vector); the broker (`camera-broker.ts`,
  `camera-stream.ts`) sharing one device stream per camera and size among every reader, each reader handed the newest
  frame, a snapshot taken from a running stream when there is one, held up through `remote-access.ts` `holdCamera`;
  `bin/host-camera` (`list`, `snap`, `stream` as raw MJPEG, `record` through ffmpeg, `serve` as a local MJPEG server
  OpenCV reads, `controls`, `status`; `camera.routes.ts`, frames and control changes floored at the maintainer); the
  `camera` MCP server (`camera-tools.ts`: `cameras`, `snapshot` returning the frame to the model as an image, `controls`,
  `watch`, `events`, `stop`, `sessions`), reserved as outside content and mounted only where a reachable computer
  advertises `camera`, with its guidance (`guidance/host-camera.ts`); and watching sessions (`watching.ts`, files in
  `watching-store.ts`): a frame kept every `everySeconds` and on a change past `onChange` (downscaled greyscale compared
  by `sharp`, `watching-change.ts`), an events file, a wake of the starting conversation at most once a minute
  (`watching-wake.ts`), `CAMERA_MAX_WATCH_MINUTES` (240) and `CAMERA_KEEP_FRAMES_DAYS` (7), frames swept by the
  retention sweep. Measured end to end on rog over the real netd and uplink (topology, "Native capabilities a computer
  lends a sandbox").
- (2026-12-14) Any agent turn can have a picture made by a model of this sandbox that can draw, whatever its own model,
  with no subagent and no browser: the `images` MCP server's `make_image` (`agent/run/images/`). Which models draw is a
  provider fact (contract `provider-traits.ts` `draws`: today Codex on its own loop, on OpenAI's route), and which of
  them a picture goes to is the **Images** job (`image` in `CORE_MODEL_ROLES`), read as a preference: its models that
  draw, in order, else the first provider that draws on its default model (`image-backends.ts`). A call files a
  background job in the calling conversation and answers at once with its id, since a picture takes 20 to 120 s; three
  draw at once per sandbox and the rest queue (`images-tools.ts`). The job asks for the picture as a sealed request with
  the loop's own picture tool left on (`runSealedPicture`, below), at the workspace root, so the file lands in
  `.intentic/records/artifacts/imagegen/`, shared by every checkout; its end names the file, its size, the model and
  how long it took, or quotes the provider's refusal. The server is mounted on both paths (`harness-servers.ts`
  `imagesServerFor`) only while the health sweep says something can draw, and never on a turn whose own loop draws (a
  native Codex turn has its own tool), a core-tools (lean) turn or a role that may touch no files.
- A device or desktop sync joins with a command that carries a short code, never a token
  (`peers/redeem-codes.ts`). The code is 8 characters, single-use and expires in 10 minutes. The device's script spends
  it at the public `POST /system/redeem/<code>`, which is rate-limited, and gets back what the command used to carry. Codes live
  in memory only, so a restart voids them and the person copies a new command.
- (2026-12-21) **One enrollment per OS install** (`hosts/enrollment/install-records.ts`, in `/history/host-enrollments.json`). The record
  holds up to two grants: the device card that lends the computer to this sandbox, and access to this sandbox's files
  (`files`: an SSH key, and `sync` or `mirror`). An agent sends its key when it redeems a pairing
  (`POST /system/hosts/enroll`, `hosts/enrollment/install-doors.ts`) and gets whatever the pairing is good for: setup's both, a
  card's Connect the device alone, Enable sync the files alone. A member below maintainer is only ever given a `mirror`
  pairing, so holds a record with no card. An agent from before 1.468.0 still asks for its files at
  `POST /system/authorized-key`, which is the same grant on the same record.
  - Dropping the file grant (the agent's `sync uninstall`, another computer taking the sync over, the Sync tab's revoke)
    leaves the card. Removing the card ends the record, and with it the key.
  - An enrollment unused for ninety days, through either grant, ends whole (`dropUnusedInstalls`, once a day, never
    within an hour of a start). A computer that was off for three months keeps its folder and its card, and one Connect
    command pairs it again.
  - The record is written with the machine id its agent sends, and older keys of the same computer and environment go at
    once (`hosts/host-dedupe.ts`). One rule decides what is learned, there, at connect and from a sync report
    (`identityLearned` in `hosts/enrollment/file-access.ts`): a real id only, never a stand-in `card:<name>` one, and for a
    device only in the environment its pairing is for. An agent that sends nothing says its own later.
  - Releases before 1.468.0 kept the file grants in `/history/sync-enrollments.json`. A boot step folds that file into
    the records, and every write of them rewrites it, so a sandbox put back on an older release keeps its computers
    (`hosts/enrollment/older-sync-file.ts`).
- A sandbox's network fence (2026-10-27, `schemas/egress.ts`) is `ic`'s on the host: the daemon only shows it and
  relays `set-egress`, gated on the agent's `egress` feature and maintainer-floored like every device op. The daemon
  sits inside the fence, so it can never loosen one by itself: a loosening carries the owner's passkey over the exact
  change, signed in the editor, and the machine agent checks it against the owner keys it pinned. Those keys are filled
  here on every `set-egress`, whatever the caller sent (`hosts/egress/owner-keys.ts`: the owner's passkeys for the
  rpId the request's origin implies, the exact origins admitted for it, the Android app's included), and
  `GET /system/egress/owner-keys` hands the editor the same object to hash, with the exceptions this sandbox's cards
  suggest (an SSH host, a network disk or a VPN gateway on a private network, `hosts/egress/suggestions.ts`). The
  Devices read marks this sandbox's own row `egress.hostShell` when one of its device cards runs commands on the
  machine it runs on (`hosts/egress/host-shell.ts`), which reaches past any fence there. While
  `/run/intentic/egress.json` says the fence is enforced, every turn's guidance says so in one line
  (`agent/prompt/guidance/egress-fence.ts`), with the policy file and the owner’s authority over exceptions.
- (2026-11-10) A network disk can be reached through one of the owner's computers (its card's "Reach it through",
  `via`). The sandbox's own packets leave through Docker's NAT and its names resolve on public DNS, so a share the PC
  opens through its own VPN client, or by a name only the PC's resolvers know, does not answer from here. With `via`,
  mounting opens a `devices reach` tunnel to the server's port 445 that the computer dials itself
  (`hosts/device-tunnels.ts`), and the kernel mounts `//server/share` with `ip=127.0.0.1` and the tunnel's port, so the
  server still sees its own name (`netdisk/netdisk-relay.ts`). The tunnel's port is written beside the disk for as long as
  the kernel can hold the mount, so a daemon that restarts under it reopens the same port, standing, before the
  computer has reconnected. At boot an auto-mount disk waits up to three minutes for its computer. A failed mount says
  what the computer said, and `devices reach --list` shows each tunnel and its last refusal. `devices reach <device>
  <host>:<port>` opens the same kind of tunnel to anything else that computer reaches.
- While the owner is away (`agent/away/`, settings `whenAway`) an agent's own question does not stop it: a plan the agent
  chose to make is approved, and a question is answered with the option marked recommended, else the first, or with the
  agent's own judgement when it has no options (`away-answers.ts`). Where the guardrails queue `agents.nightQuestions`, or
  the settings still say `questions: defer`, the question is kept for the owner instead. Permissions, held commands, plans
  the owner asked to review and a runtime's bare yes-or-no (a Pi extension's confirm, an ACP form of nothing but
  checkboxes) still wait. Away is nobody having touched an editor for `afterMinutes` (30 until changed; `system/presence.ts`
  `editorQuietMs`, counted from the daemon's start at the earliest) with `carryOn` on, or nobody being at one since the
  owner said they were leaving (`leftAt`, the Agents board's moon), which `owner-back.ts` takes out when somebody returns
  after a minute or more. (2026-12-22) It was a night until then, with hours on the schedule zone (`nightHours`): a stored
  one is folded into `whenAway` (the contract's `settings-history.ts`), keeping the owner's off and dropping the hours, and
  `GET /settings` still serves it, and a save still takes it, for a phone or a tab from before (`settings.routes.ts`).
- One turn: `agent/run/turn/turn-admission.ts` admits it, `turn-plan.ts` picks a runtime, it runs in the
  conversation's worktree (or the main tree, or a remote runner), and `conversations/land/land.ts` lands the result as
  uncommitted changes. When an isolated Claude Code turn is about to stop, each repository's own `turn` checks run
  once on what it changed, and what they find is said back to the model, which fixes it or says why not
  (`agent/run/turn-checks.ts`); nothing holds the turn or its land. Nothing checks the work after it lands: the
  dependency reconciler (`workspace/deps/reconcile-deps.ts`) installs when a land moved a manifest or brought a new
  project, and CI checks what the owner pushes. An agent may install inside its turn: an isolated one into its own
  copy, a main-tree one in the install lane. The command gate every runtime consults decides it (`guard/command-guard.ts`,
  `agent/providers/project-installs.ts`), from what `agent/run/turn/turn-safety.ts` set on the turn. Its judge reads
  the owner's own `.intentic/config/safety.md` and then the lines a person allowed with a card's Always
  (`roles/owner-grants.ts`). Those lines live on the auth root, which a turn cannot write. They are listed under
  Sandbox-wide permissions on Access ▸ Allowed and are never shipped in a definition export.
  Before anything is asked, the gate refuses outright a walk of `/`, `/history` or a home, a `git stash` that changes
  the shared stash, and a `fuser -k` on a file every process has open (`safety/shared-sandbox-refusals.ts`): each costs
  the other conversations, not the one asking.
  For a command holding a secret reference, `secrets/secret-judge-facts.ts` tells the judge what the text cannot:
  that the reference is replaced by its value before the command runs, and for each named secret whether it exists,
  its host guard and hosts, and whether it needs a named approver, never the value or who approves. A verdict is
  reused within a turn only while those facts are unchanged (`safety/command-judge-cache.ts`).
  When main's CI fails, one fix agent takes the failing streak and is sent every later failure: the pipelines
  extension's (`_extensions/pipelines/src/server/main-fixer.ts`, since 2026-11-26; the daemon's `ci/` until then). The
  daemon keeps CI ingestion, which the fixer builds on: the webhook door and the poller, the forge clients
  (`forge/`: runs, jobs, logs, annotations, re-runs, hooks, deployment reports, repository creation), the runs cache,
  edge detection (`ci/events.ts`) and the CI feed, which reaches the extension's event stream with each failed job's
  detail (`seams/ci-feed-bus.ts`). The extension reads the forges through `ci/ci.routes.ts`'s forge routes, claims
  main lines' failures while its Main CI repair job is on a rung (`ci/main-line-claims.ts`, so `ci` automations listening on every
  branch stay off main), and took over what the daemon kept of main's repair once (`ci/repair-hand-over.ts`). `agents
  ci` reads what main is known to fail on from the extension's `main_failures` tool, and what the sandbox's own test runs
  on clean trees at main commits saw fail (`local`, read from the output filter's record under `logs/test-outcomes/`,
  output-cleaners' README) from `GET /ci/main/local` (`ci/local-main.ts`), which covers suites CI does not run.
- The Pi capability uses its own RPC probe (`runtimes/pi/pi-probe.ts`), shared by the card's status and runtime
  health. A missing CLI stays pending so adding the card can save it before the rebuild that installs its `pack`;
  an installed Pi with no configured models asks for sign-in. The probe sends no model prompt and creates no session.
- Pi is also a loop for `endpoint/<id>` turns (2026-12-05). The image carries the `pi` CLI (`image-packs/pi.Dockerfile`,
  standard profile, the pack the Pi card names), and an endpoint turn needs no Pi card. A lean turn on
  the default loop moves to Pi before preflight (`agent/run/decide/turn-loop.ts`) when Pi at the 0.99 floor answers
  `--version` (`piVersion`, cached per command) and the privacy shield allows Pi's route; otherwise it stays on Claude
  Code. `runtimes/pi/pi-endpoint-plan.ts` reads the card, the model's catalog row and the serving program (a llama.cpp
  `/props` probe). `pi-endpoint.ts` renders a `models.json` and `settings.json` from them into a config directory inside
  the turn's own directory (`PI_CODING_AGENT_DIR`, never `~/.pi`). That config holds one provider, `intentic`: the
  model id as the server lists it, `openai-completions` (or `anthropic-messages`), compat flags by server kind, the
  endpoint's reasoning profile, compaction scaled to the window, and on local timeouts a 15-minute first-token wait. A
  lean turn starts with `--tools read,bash,edit,write,ask_user,mcp__*` and `--offline`, and gets a names-only skill
  index in its appended prompt instead of `--skill` folders. The daemon's extension repairs weak-model output on Pi's
  own hooks (`runtimes/pi/pi-output.ts`, with `pi-output-text.ts` and `pi-output-loops.ts`), as far as the turn's
  profile asks. A lean turn (`full`) gets every repair. A misspelt tool name is fixed to the real tool; an unknown
  one is answered with the tools that exist, and the third strike ends the turn. A call written as text is promoted
  to a real call when its name and JSON are exact, and nudged otherwise. Leaked `<think>` reasoning is moved out of
  the answer, in the stream too (`pi-think.ts`). An empty reply, or one that announces a call without making it, is
  nudged at most twice. A call that fails the same way gets a note from its third time and stops the turn at its
  sixth (cycles up to four calls long). A reply that loops on itself is cut. A standard turn (`light`) gets the name
  fixing and the text-call nudge only. Each repair is counted on the `/repair` hook and reaches the usage row as
  `outputRepairs`.
- A conversation's results, the documents its calls recorded writing (Word, OpenDocument, RTF, PDF, decks, sheets, web
  pages), are listed at `GET /agents/{id}/documents` and served as bytes at `GET /agents/{id}/documents/raw?path=`
  (`conversations/produced-files.ts`, 2026-10-13). Both are on a guest's list, which has no Files: a guest takes the
  files of a conversation it owns and nothing else, and a member takes them wherever it may see the conversation. Only
  a recorded path is served, never one with `..`, an absolute one, or one with a link on the way. The bytes come from
  the conversation's checkout until a land into the main tree carried the file, and from the main tree after that,
  which keeps them downloadable once the checkout is removed. A land pressed with `includeDocuments` (the editor sends
  it in plain words) first stages each recorded document by force, so one git ignores, or one the land would set aside
  as scratch, goes with it; any other ignored file stays where it was.
- Conversation titles describe the requested work and its specific problem or goal, rather than a bare project or filename
  (`agent/models/title-namer.ts`). The visible title keeps its action; a separate category supplies the board's tint
  and glyph. The naming pass rejects bare labels and oversized replies through the helper's fallback chain. On a
  later turn it can repair an old bare automatic title from the opening request; useful model and plan titles keep
  their rank, and a person's explicit rename is never changed automatically. An opening message under five words, or
  one that only greets, asks no model: its title stays the words cut to a line, and the first later turn with enough
  to say names the conversation from both messages (2026-11-30; a "hi" cost a side call on every new chat).
- A helper job (a session title, a land's commit subject, the safety judge's verdict, the chat router's pick) is a
  sealed request on the same seam (`agent/run/sealed/sealed-request.ts`): the runtime's own arm plans it and its own loop
  runs it, with `policy.sealed` (`agent/providers/agent-request.ts`) withholding every tool, server, instruction file
  and saved session, so its prompt is everything the model reads. Its failures go through the turn's classifier into
  the records the next request's account choice reads, and a spent allowance is planned once more onto a sibling
  account. No conversation or board row is made for it; `agent/models/role-model.ts` walks the job's chain of models
  over it. A runtime serves helpers by declaring `sealed` on its adapter (Claude Code, Cursor, OpenCode's Gemini, Codex).
  A picture ask (`runSealedPicture`, 2026-12-14) is the same request with `policy.drawing` keeping the loop's picture
  tool on, reference images attached and a five-minute deadline; it answers the paths of the pictures the loop filed.
  (2026-10-07) Before, each runtime had a one-shot path of its own beside its turn, and each had drifted: the privacy
  shield refused Cursor's for its runtime, a conversation's grant never reached it, and Cursor kept its own account loop.
  The walk keeps a ten-minute memo in memory of a rung that just failed (a throttle, an outage, a refused sign-in), as
  a health signal; a rung's spent allowance comes only from the ledger and the readings (`role-model-quota.ts`
  `spentRung`). (2026-11-19) The memo also held a rung two hours for any refusal worded as a spent allowance, a second
  copy of the ledger with a horizon of its own; timing that half off the ledger instead was rejected, since the ledger
  already is the timing.
- Whether an account, or a provider's accounts together, can serve a model now, and until when, is one rule over one
  set of facts (2026-10-20). The facts are the account rows (a revoked sign-in, a seat mark, a translator bench, the
  polled reading, the models the translator routes to the credential, `agent/providers/translator-models.ts`) and every
  refusal on file in one ledger (`usage/provider-refusals.ts`), each the latest of its kind for
  the account and model it names. That includes a spent allowance another of the owner's sandboxes on the same account
  met, heard through the platform (`agent/providers/accounts/pool-signals.ts`, `source: "another-sandbox"`). Each usage reader places its windows in allowance groups (`groups`, `within`, stable `id`s) and states a window's length only where the provider's answer says it
  (`periodSeconds`: Codex's `limit_window_seconds` and the app-server's minutes in `usage/translator-usage.ts`, Kimi's
  throttle windows, Claude's `session`, `five_hour`, `weekly_*` and `seven_day*` keys in
  `agent/providers/claude/claude-usage.ts`, a Google bucket's `window` or the period its id and name spell in
  `usage/google/model-pools.ts`), and the rule reads `periodSeconds` alone, never the pool's words. Two endpoints
  reading one window name it alike (`3p:7d`, `gemini:5h`), so a new reading meets the one it replaces by id
  (`usage/drift/continuity.ts`): a window it no longer names is carried, marked missing, and a window it reads with no
  length (Google's per-model view standing in for its summary) keeps the length the last reading stated for it when its
  reset fits within that length, else stays unknown. (2026-12-17) Before allowance groups a reading was a flat list of
  pools keyed by each endpoint's own word, matched to one another by their labels, and the per-model view was made to
  state a week: a Gemini allowance renewing every five hours was drawn as a week. `account-usage.json` written then
  reads as groups (`flatPoolsIntoGroups`), and a refusal, run-out or learned rate filed under an old key is read through
  the contract's `windowFor`, never rewritten. The rule is the
  contract's (`models/plan-pools.ts`: `serviceStates` per account, `fleetCapacity` per model), which lays every
  standing refusal on the reading it covers (`judgedReading`). The daemon reads it through
  `usage/serviceability/serviceability.ts` for placement, holds, the role ladder, the spawn listing and
  gate, and Auto. Which account a turn then runs on is decided in one module, `agent/providers/accounts/placement.ts`:
  a turn naming none, a move off an account that cannot serve, a cold conversation's re-placement and the gateway's pin
  order, the fan-out planner's load counted where it carries the provider (Claude). `usage.placement` answers it for the
  turn its asker would send, on their loop and among the AI accounts they may run on. 2026-11-19: each subsystem used to
  pick for itself and the browser predicted the pick from its own rows; both were rejected, as one picker's fix never
  reached the others. The editor runs the same rule on the same rows and the whole ledger (`/agent/refusals`, then each
  change pushed whole), for the rail, the picker's rows and accounts, the composer's offers, and the model a job's
  button names: the first rung of its ladder no account is spent on, as the run opens on it (the contract's
  `openingRung`, read by `agent/models/run-role-model.ts` and the editor's `roleModel.ts`). A rung naming the account
  that pays (a setup entry's `account`) is judged on that account alone, is dropped from the ladder once that account is
  no longer connected (`readyChain`), and the turn it opens names it (`agent/run/turn/turn-routing.ts`). Both judge at the
  sandbox's clock, every reading taken as it stands then, so a window past its reset is lapsed on both sides alike
  (2026-11-19). The daemon also publishes each provider's picture whole, judged (`usage/serviceability/capacity-feed.ts`:
  every fact, each account's verdict, where an unnamed turn runs by `agent/providers/accounts/placement.ts`, whether the
  provider is failing or throttling by `agent/providers/provider-health.ts`, and the next instant the clock alone changes it):
  `capacity-watch.ts` judges a provider again on every reading, refusal or outage change and at that instant, re-reads
  its accounts at a reopen, and sends the result to every window that asked (`/events` `capacity`). Before it a window
  assembled the picture from four reads that arrived apart and could not see the daemon's load-aware pick. Before, one refusal was filed three times (the provider's last refusal, a routed model's bench in
  `model-cooldowns.json`, a Cursor account's run-out in `observed-limits.json`), each with its own horizon and settle
  rule, and every surface judged by a different subset. So the picker greyed a model the spawn listing offered, the rail
  showed an account the daemon called spent, and Sol children were spawned onto a Codex every account had refused.
- Whether a subagent starts now or waits as pending is the fan-out planner's (`agent/run/spend/budget-planner.ts`,
  projected by `budget.ts`, asked by `agent/subagents/fan-out-budget.ts` on readings at most five minutes old). It
  projects each account's windows from what one point of them costs (`burn-rates.ts`: learned per account for Claude,
  and for a routed provider's pool as a whole, since its gateway files no turn under an account) and what a child of the
  model spends. Where nothing has learned what a point costs, that projection is a guess, so the account (or pool) takes
  one child at a time, its probe. The siblings wait until a reading after the probe teaches the figure, the probe ends,
  or it has run twenty minutes, and then start as many at once as the measured figure leaves room for. A child its
  parent moves onto another provider (`send` naming one) is asked the same, and a move the budget would hold is refused,
  the child left where it was. A provider whose
  last reading has closed (every window past its reset) is judged the same way, as one pool with no figure, and the
  spawn listing says it is metered and when it was last read. 2026-12-14: Kimi's newest reading was four days old, the
  listing called it "not metered", and four children moved onto K3 at once emptied its five-hour window in ten minutes;
  no routed provider had learned a point's cost in two months, so each was priced at the Claude-calibrated prior.
- The planner reserves time for each running or admitted turn. A short Sonnet estimate used to shorten the
  reservation for an Opus turn already running. Interrupted turns still teach the planner how fast a model spends.
  Only completed child turns teach it how long a task takes. If a measured allowance would run out before a reset
  due within 90 minutes, even the first child waits.
  Queued tasks keep their IDs and dependencies across a reset within their retry horizon. Automatic retries also
  need room in the budget and a free seat under the parent's limit. When a window of five hours or less runs out
  with several turns active, the planner admits children up to two concurrent turns on that account or routed
  pool for one period after the reset. Running turns and reservations both count toward the two.
- What a refusal leaves on record is read as narrowly as it was given (`agent/run/frames/classify-failure.ts`). An
  account its provider refuses outright, like Cursor's `[role_forbidden]` (code `account-not-entitled`), is filed against
  that account as an entitlement refusal, which blocks it for every model for a day. Placement, the spawn gate and a
  conversation remembering that account all move off it. A routed account Google will not serve until its owner
  verifies it (403 `VALIDATION_REQUIRED`, "Verify your account to continue.") is kept beside its credentials
  (`agent/providers/translator-verification.ts`) until Google says it is clear, and the gateway places no request on it,
  pinned or unpinned. A turn that still meets the sentence, every account left waiting so, is coded
  `account-not-verified`: nothing re-runs it, a child moves to its fallback, and the frame names the accounts to verify.
  An answer settles a spent allowance only for the model it came
  on, or a model whose pools that one's cover (`usage/provider-refusals.ts` `settledBy`), and a running turn's later
  fresh answers count as well as its first. An answer settles only what was filed before its request went out, since a request already in flight proves
  nothing about a refusal that came after it (`agent/run/frames/frame-reducers.ts`). The reset is the vendor's own word
  where it gives one (`usage/reset-sentences.ts`: "Resets in 166h40m39s", "try
  again at 5:46 PM"). A loop's retry and the translator's bench only set the earliest re-run, and a pool the sentence
  names by length ("your 5-hour usage limit") reopens when the reading says that pool does. A refusal that names no
  instant takes the sandbox's standing word on the same pool: the refusals on file for the model
  (`agent/models/limit-reset.ts` `standingReopensAt`). The ledger files such a refusal with the reset of the pool it was
  refused in, read off the account's reading as it files it (`poolResetsAt`, the contract's `refusedPoolReset`), and the
  verdict ends it there, in the daemon and every open window at the same instant. (2026-10-20) Before, it stood past
  that reset until the next reading landed, up to the 15-minute idle sweep, while the picker already said "back at".
  That reset is the sandbox's guess, not the provider's word, so a reading taken after it still outranks it: a weekly
  pool read at a rounded 100 once the five-hour one reopened keeps the refusal standing until the weekly reset
  (2026-10-21). A refusal that names its instant is filed with the pool that instant is the reset of (`pool`), or, where
  every pool its model spends is current and publishes its reset and length and none resets then, as a pool of its own
  that holds that model alone (`poolUnpublished`), read off the refused account's reading as the ledger files it (the
  contract's `refusedPoolOf`). The verdict pins exactly that pool, and answers the refusal early only once that pool has
  renewed with room. (2026-11-19) Before, every judgement matched the instant again against whatever reading it held,
  within half an hour, in the daemon and every open window, and a Codex refusal on one model was pinned on the weekly
  pool for four days (2026-11-14); re-inferring it on each judgement was rejected, since the reading that can say is the
  one beside the refusal. A refusal filed before, one naming no account over several, and one whose reading could not
  say (no reading, a pool with no reset or length, a window closed since it was read) are still judged that way. A
  spent allowance in a
  routed refusal envelope stays a spent allowance, not a model off the plan. An admin-granted credit ("send a request to
  your admin") is filed `unmetered`, so no usage reading answers it.
- Grok publishes one pool, weekly or monthly by plan and shared with the rest of the account's Grok use, and no
  five-hour window. Each of its three sign-ins is read by whatever holds its token (2026-12-23): Grok Build is asked
  over ACP on the account's own process (`runtimes/vendor-cli/vendor-cli-usage.ts`), since the daemon never reads a
  token out of a CLI's home, while OpenCode's sign-in and the translator's are read from the endpoint that CLI asks
  (`usage/grok/grok-usage.ts`). A free account's answer names no figure, exactly as a paid one's does at zero, so a missing
  figure reads as zero only on a plan known to be paid and is otherwise no reading. The free plan's own daily cap shows
  only in the refusal, which is filed `unmetered`.
- Z.ai and Meta each publish a five-hour pool inside a weekly one, shared by every model (`runtimes/minted/minted-usage.ts`,
  2026-12-23). Z.ai tells the key a turn runs on (`usage/zai/zai-usage.ts`): it answers a refusal as HTTP 200 with a code
  of its own, a plan bought before the weekly pool has none, and its row named `TIME_LIMIT` is the month of web-tool
  calls, shown but never holding a turn. Meta tells the sign-in's token, never the key (`usage/muse/muse-usage.ts`), so
  the token is stored beside the key and stays on this sandbox: an account copied in from a connection hub, or connected
  before the token was kept, is read only from its own turns, where Muse Code passes on what each answer carried
  (`usage/changed`). Meta names no figure until the plan is first used in a new five-hour window, which is no reading,
  never zero. A Z.ai refusal is still asked of Z.ai (`agent/run/frames/asked-refusal.ts`): its words tell a spent plan from a
  model the plan lacks.
- A spent allowance on a plan that publishes no reading (Devin's, Cursor's, an admin's credit) is believed two hours
  when its words name no instant, and for the length of the pool they name where they name one ("Your weekly usage
  quota has been exhausted": a week; `usage/provider-refusals.ts` `unreadHorizon`). A provider whose models all spend
  one allowance (the contract's `oneAllowance` trait: Devin) files it under no model, so it holds every model of the
  account. An automation's wake on an account nobody named answers a spent allowance with `move`
  (`automations/wake/wake-fallback.ts` `wakePostures`): the held turn goes at once onto another of the provider's
  accounts with room, and only where none has room does its ladder step to the next model. (2026-12-16) Before, a
  Devin account's weekly quota was believed two hours and for the one model refused, so the oldest connected account
  took every new turn and was refused each time, and the x-grow job fell back to Claude Haiku while ten Devin
  accounts had served nothing.
- A rate limit is filed only where something shows an allowance spent (`agent/run/frames/limits/limit-cause.ts`, one decision
  for every loop): the provider's words, a reset it names past a retry's horizon, a typed signal, the records reading
  every account spent, or the translator gateway's verdict, which outranks all but the words. Anything else is a
  throttle, coded `provider-outage` and marked `throttle`: nothing is filed, the turn waits on the provider's backoff,
  and the backoff says it was a throttle that opened it, in memory like the breaker it rides (`provider-health.ts`,
  published as the capacity's `degraded.cause`). `rate_limit` keeps meaning a spent allowance. (2026-11-19) Only routed
  turns told the two apart, through the gateway; a native Claude account, a Codex or a Cursor one was held spent by a
  throttle until a reading or a turn answered it. Recognising each throttle's wording was rejected: an unforeseen one
  would be filed again.
- What carries a conversation on with nobody pressing anything is one derived value on its card, `next`
  (`conversations/actor/conversation-next.ts`): a held turn's re-run or move, a memory hold's send once memory frees, or
  messages booked for a time or another conversation's land. The registry derives it every time it projects the card,
  from what the conversation holds and its answers to the walls (the sandbox's followed as Settings changes them,
  `conversations/actor/wall-answers.ts`), by the same rules the movers act by: the resume pass fires a held turn by
  `conversations/actor/limit-booking.ts`, the room release and the booked release send by theirs. The lane, the card's
  corner, the chat's bar and the phone read only `next`. (2026-10-20) Before, the booking was copied onto the stored
  ending and re-synced every beat, a memory hold's send was never on the card, and each surface rebuilt "does it go by
  itself" from its own subset of fields, so a card said "sends when memory frees" in its corner while waiting in
  Attention. The pass still withdraws a "resuming" whose answer is now to wait (`agent/run/turn/holds/held-standing.ts`).
- A turn turned away at the door that handed a person's words back to the queue ran nothing, so its refusal stands only
  for those words (`conversations/actor/turn-failure.ts`). Its ending keeps the one its `begin` replaced (`over`), and it
  is not counted as a turn. Once none of its words wait (taken back, or booked for later, where the booking speaks), the
  card goes back to that ending. (2026-11-24) The refusal used to replace the ending for good: a person took back the
  one follow-up a memory refusal held, and the card sat in Attention as Held, holding nothing, its work long landed.
- When and where a spent allowance's held turn goes is derived, never kept (`agent/run/turn/holds/held-verdict.ts`
  `heldVerdict`). The hold stores only its intent: the provider, model and account it was refused on, the owner's
  booked move and whether it carries the session, a person's pick, and the refusal's own reopen as evidence. Every
  pass reads the records against that intent: the allowance wall in front of the route it would take, whether the
  provider's accounts can serve its model, and, for a booked move, an account with room. The one rule over that reading
  (`conversations/actor/limit-booking.ts` `limitBooking`) is what the pass fires by and what the card's `next`, its
  `limitResetsAt`, the admission's shut window and the sleep wake state, from the reading the pass leaves on the hold
  (`held-read`, its only writer, memory only; a pick reads one through the same module as it re-points the hold). So a
  hold whose account reopens before the instant it was refused with goes at the pass that reads it open, a booked move
  whose account has been spent since goes onto another with room, and waits on its own account where none has, and a
  pick waits on the picked account's wall as the records say it at each pass. The reset's grace, a child's 15-45 s
  spread and its horizon, and the answer to the limit apply as before; a reading inside the grace after a reopen it
  read keeps that instant once the records stop calling the account spent. (2026-11-19) The hold used to carry copies of
  these answers that paced passes reconciled: a re-time once a minute for an untimed hold and for a timed one whose model
  could be served again, the wall written onto it every beat, a pick's reopen frozen at the pick, and a move's account
  judged once at the failure and then waited behind. Each reconciled after the fact, and the card said what the pass
  would no longer do until the next one ran. Keeping the stored instants and adding one more reconciliation was rejected.
- A person's unsent message is a draft the sandbox holds, one per person and conversation, in
  `/history/composer-drafts.json` (`conversations/drafts/composer-drafts.ts`). `agents.drafts` lists only the caller's
  own. A write names the revision it was edited from, and is answered with the newer draft instead of overwriting it
  when another window or device wrote since. `agent.run` carrying `draft` clears exactly that revision as it takes the
  message. Every change pushes the `drafts` domain to the writer's own `/events` connections only (it carries no
  words, and nobody else's windows read that person's drafts back), and sets the card's `unsentAt`, so the idle
  archive leaves a conversation somebody is still writing to. 2026-10-27: until then the push went to every window,
  so each member's typing made every member's every window re-read drafts that had not moved. Each change is also
  counted per person for the daemon's run (`generation`): a write or a clear answers with the count it made, a list with
  the count it was read at, and the push with the count as it went out, so a window that made every move since its last
  read reads nothing back. 2026-11-06: until then the typist's own window re-read the list after every pause in typing.
  A draft never goes by itself
  (`next` never names one), and no model reads it until it is sent, when the privacy shield judges it as the message.
- A conversation no turn has started has no registry entry for `agents.react` to mark, so `agents.reactDraft` keeps
  the caller's marks on it in the same file, beside the words but never in them (`conversations/drafts/draft-marks.ts`):
  no write or clear of the words moves them, the empty-words clear included, since an open new chat has no draft at
  all. They are per person like the draft, capped at the registry's kinds, listed by `agents.drafts` (`reactions`), and
  pushed as the same `drafts` domain. `agent.run` moves the sender's marks onto the entry its send opened, by name and
  at the instant each was pressed, and drops them from the file. The route refuses a registered conversation. A
  discard is the client's to say (one `on: false` per mark): the daemon cannot tell it from a composer emptied by hand.
- Nothing the resume pass sends goes into an allowance the records call spent. Before it fires any hold, it asks the
  allowance wall in front of the account the turn would go on (`agent/run/turn/holds/allowance-gate.ts` `wallAhead`, over
  `allowanceWall` in `usage/serviceability/`, the one reading the allowance gate and an account pick read too). A spent
  allowance's hold is judged with that wall at every pass (`heldVerdict`, above), so the card's `next` states the
  instant it actually goes. (2026-10-19) A pick between two spent Claude accounts read the second off its rounded
  reading, which never proves a Claude account spent, stored "now" on the hold, and the next beat sent two turns to be
  refused within seconds.
- Codex sends steering after `turn/started` acknowledges the active turn. A refused message becomes a follow-up
  on the same thread once that turn settles; this preserves accepted input even when completion wins the race
  (2026-10-01). Final completion closes steering admission before yielding terminal frames, while planning keeps
  the queue for execution. Stop sends `turn/interrupt`, with a process kill after three seconds if it does not settle.
- A Claude SDK exit that repeats an already reported refusal keeps that refusal's classification and recovery hold
  (`agent/run/harness/sdk-failure-stream.ts`). A rotated OAuth token is renewed and the interrupted turn resumes
  automatically; a different failure still surfaces, and a credential that cannot be renewed asks for reconnection.
  Rotation itself no longer interrupts a turn (2026-12-08): the CLI keeps the access token it started with, so every
  turn on a stored Claude account, the shield on or off and on a runner too, sends through the privacy gateway, which
  sends the account's current token in its place and asks once for a successor when the provider refuses it
  (`privacy/gateway/current-credential.ts`). Rotation runs half an hour before expiry and waits for no turn.
- What a runtime's in-process extensions put on screen reaches the chat through the contract's agent UI lane (a
  status entry, a notice). Pi's extension UI (`runtimes/pi/pi-extension-ui.ts`): `notify` is a notice, `setStatus` and
  `setWidget` are status entries, and `select`, `confirm` and `input` park on the same question card Codex's questions
  use, with the clock held while a person answers, and the pick goes back as Pi's `extension_ui_response`. An `editor`
  dialog is still cancelled (no card fits a multi-line editor). `setTitle` and `set_editor_text` are dropped: the title
  and the composer are the person's. The Claude Code loop's `informational` lines (`agent/run/informational.ts`) are
  notices by level, `info` dropped as the CLI shows it only in transcript mode. A line tied to a tool call is that call's
  status entry until its result. Hook lifecycle messages are not requested.
- Pages in chat (`agent/pages/`, 2026-10-07): the Claude Code loop's `ui` server carries `show_page` and `ask_page`
  beside `ask`, unless settings `chatPages` is off or the turn is a spawned child's, which nobody watches. A page is one HTML document, written inline or named by path.
  The files it names on disk, and libraries on the CDNs in `page-assets.ts`, are carried into it as data. Video and
  audio on disk are too large for that, so they stream (`page-media.ts`, 2026-11-12): a file a `<video>`, `<audio>`
  or `<source>` names (or a script names by absolute path) must sit inside the workspace or the turn's own checkout
  (never `/tmp`, which under the jail is the turn's own) with bytes of the format its name says. It is recorded in a
  manifest inside the stored page with its real path, size and modification time, signed under a daemon key
  (`<historyRoot>/page-media.key`) over the page's stored path and those files, its reference becoming
  `intentic-media:<n>`. The chat mints `POST /pages/media-ticket` for that page through the reader's session (refused to
  anyone who may not see the conversation that showed it; audited as a read) and plays
  `GET /pages/media/{ticket}/{n}` in byte ranges (`page-media.routes.ts`). That route serves only files a verified
  manifest names, only from the workspace or the showing conversation's checkout, and only while each is unchanged:
  a file rewritten since is refused (409), so a page never shows a different take than the one it was shown with, and
  every other refusal is one identical 404. With
  `check`, the sandbox's headless Chromium lays it out the way the chat draws it (a sandboxed frame at the column
  width, written in through the same `sizedFirst` shell, sized by the height its bridge reports) and the agent gets a
  picture and its console (`page-check.ts`). What its scripts throw later in a reader's chat comes back over the
  bridge: `POST /pages/errors` says it into the turn that drew the page while that turn runs (`page-errors.ts`), and
  otherwise the page's caption offers the reader an ask that fills the composer. It is filed under `.intentic/records/artifacts/pages/<conversation>/` and never
  rewritten (`page-store.ts`); a `replaces` redraw is a new file, and the earlier row folds. `page` frames draw it
  inline. `page_ask` parks the turn until the page's `intentic.submit` answers it. `page_draft` turn facts stream the
  markup while the model writes it (`page-draft.ts` reads `input_json_delta`). `file_draft` facts do the same for a
  Write's or Edit's text (`agent/pages/file-draft.ts`, Claude Code only, capped at 256 KiB), which a viewer open on the
  file draws as a draft until the call lands. The editor draws pages sealed: scripts
  run, no network, no reach into the editor, and `media-src` open only to the page's own media addresses. A page speaks the MCP Apps bridge (`sandbox-contract` `text/pages.ts`),
  so a connected MCP server's own `ui://` app is drawn the same way after a call to its tool (`mcp-apps.ts`). What
  that app later asks of its server goes through `POST /pages/app-call`, which calls only tools the server lets its
  app call. Without the reader's press, it calls only read-only ones.
- Code reviews in chat (2026-10-17): a harness's own reviewer, typed as a slash command or asked from a Review press,
  ends in one typed `review` event (`sandbox-contract/events/review.ts`) the chat draws as a card. Claude Code's
  `/code-review` runs with `CLAUDE_CODE_REPORT_FINDINGS` pinned on (`agent/run/harness/pinned-env.ts`), so it reports through
  its ReportFindings tool, read whole by a PostToolUse hook (`agent/run/harness/review-findings.ts`). Only a turn that
  runs a review keeps that tool in its list (`/code-review` as its words, or a fresh session judging other work); every
  other turn withholds it (`withheld-tools.ts`), and a review the model starts there reports in prose. Codex's `/review` is
  published beside the thread's skills and sent as `review/start`; its exitedReviewMode text is split into the prose
  the bubble shows and the findings the card draws (`runtimes/codex/commands/codex-commands.ts`). OpenCode's `/review` is its own
  command and answers in prose. A turn whose words open with a published command sends them first, its notes riding
  the prompt hook (Claude Code), the text after the skill (Codex) or a block of their own (ACP) (`agent/run/command-turn.ts`).
  The settle counts the turn's last review onto the conversation's card as `review` (how many findings, how many still
  open), kept until a later review replaces it (`conversations/actor/conversation-decide.ts`).
- Fresh sessions (2026-10-19): a person can open a conversation on another conversation's work with none of its
  messages, for a code review, a test pass or an ask of their own (`freshOf` on the first turn). It is that
  conversation's child in every way the daemon keeps (cut from its current work, landing back into it, folded under its
  card) but it stays the person's chat, never woken for its origin. A review or a test pass reports every turn's ending
  to its origin as a child reports to its parent (`agent/subagents/child-report.ts reportsTo`), whoever started the
  turn: the person opened it so the work could land, so the origin is asked to fix what it left open, and its own edits
  have already landed into that work. A person's own ask reports to nobody. Its opening turn is told the work as exact `git diff <from>...HEAD` ranges per
  changed repo, and a bare `/review` on Codex reviews those ranges (`agent/context/fresh-session.ts`). An agent can
  open one too, on the work of a subagent it spawned (spawn with `freshOf`): the session still hangs under that work,
  but it reports to the agent that opened it (`FreshSession.by`, `auth/principal.ts supervisorOf`).
- Home conversations (2026-10-21; "Your assistant" on screen since 2026-12-20, so the word Home names only the page):
  every member has one long-running conversation per sandbox, the one the editor's
  master view opens (`GET /agents/home`; the id is `homeConversationId(email)`). It is an orchestrator: its subagents'
  work is held on their branches until it merges what it accepts (`conversations/land/land-target.ts holdsChildren`),
  it judges that work with review and test sessions, and it lands and commits by itself when its owner may land,
  else it asks a maintainer (`turn-landing.ts askToLandHome`). Only its owner speaks into it, unless whoever sets their
  access gave it a role: then the sandbox's owner speaks in it too, it works by the role's prompt and reaches what the
  role's access holds, and its person stops only what they asked for (`conversations/home/home-role.ts`,
  [guided assistants](../../docs/architecture/access.md#guided-assistants)). Only they and the sandbox's owner see it; it never ages out; its family's pushes go to its owner alone (`push/push-audience.ts`). It
  works by `.intentic/config/home.md`, or the default policy, carried as a note (`conversations/home/`).
  Its title is derived as `Home · <owner name>` (email when no name is available, `Home` for the loopback owner),
  without a naming-model call. Older automatic titles follow the same rule when loaded; a person's rename stands,
  and neither a model nor a plan heading replaces it (`withHomeTitle` in `conversations/registry/agents-registry.ts`).
  `GET /agents/attention/mine` is every member's own attention count, which each sandbox's icon wears there.
- Who is speaking (2026-12-22, `agent/context/speaker-note.ts`): in a sandbox with more than one person, a turn a person
  asked for carries a note naming them as they signed in, what they are to the sandbox and who else writes there; words
  said into a running turn are headed the same way. `later` in the watch tools wakes a conversation once, up to a day on,
  with nothing to check, for agents with and without a shell (`agent/verification/watchers.ts`).
- A home stays as cheap as an ordinary chat (2026-10-27, `conversations/home/home-rollover.ts`): once its context
  reaches `HOME_FRESH_OVER` (150k tokens), or half of it with the prompt cache already cold, its
  next turn opens a fresh session instead of resuming the old one. That session gets a summary (where a model is set for
  hand-off summaries), the latest messages, its subagents and where each one's work stands, and the home policy again.
  The chat keeps every row, and a `fresh_start` row marks where the model's memory starts over. Its owner can also
  start it fresh (`POST /agents/home/fresh`) or clear its history (`POST /agents/home/clear`: every row and saved
  point goes, nothing landed or committed moves). The subagent reports a home waits on come back shorter
  (`HOME_REPORT_BOUND`, with the retrieval handle). Each of its lands is named on its `landed` row, and the commit it
  became is filed on its card (`AgentSummary.commits`), so the chat can say what was committed. `pnpm --filter
  @intentic/sandbox bench:home` compares a home's turns with everyone else's off the spend ledger.
- Any other conversation starts fresh only where a message asks (2026-12-22, `startFresh` on the turn, the composer's
  Start fresh): the same chat, card and branch, answered in a new session that opens as a home's does, on a summary where
  a model is set for one, the latest messages, where the work stands and the subagents it started
  (`agent/run/turn/holds/turn-continuation.ts`). `sessionFor` (`conversations/registry/routing.ts`) leaves the session out;
  a re-run of a turn that had opened its new session goes on in that one. A card says when it is worth offering
  (`AgentSummary.freshPays`, from its context's size): `now` from 150k tokens, `cold` from 100k, which pays only once the
  prompt cache has expired. The thresholds are where the calls spent finding things again are won back (`FRESH_PAYS_OVER`
  in the contract's `schemas/providers/handoff.ts`). The spend ledger stamps such a turn `homeFresh: "asked"`.
- Home-only members (2026-10-22): a grant of `agents: "home"` (tier `guest`, areas optional) makes a person's home
  conversation their only way in. Every write that names a conversation refuses any other
  (`conversations/home/home-conversation.ts refuseUnlessHome`), so they start nothing of their own. They see their
  home and the sessions it started or opened to judge, and nothing else (`auth/fleet-scope.ts visibleTo`). The grant's
  `lands` is one answer to two questions, whether their home lands by itself and whether they may press Land on it
  (`landsHere` in the contract's `schemas/members.ts`; `POST /agents/{id}/land` carries `home: "land"`, read by
  `sandbox-contract` `protocol/member-reach.ts`). For every home, that answer is read from its owner's grant at the land, not latched when the
  home opened, so a re-grade holds the next land (`turn-landing.ts decideLanding`).
- Who a turn acts for decides what it reaches (2026-10-26, [access.md](../../docs/architecture/access.md)). A
  conversation latches `people` and `services` (`conversations/actor/identity-latch.ts`); `access/principal-chain.ts`
  turns each into limits (a roster row; a service's steward held to its access profile; every access profile listing
  the role the turn wears; a bound organisation's ceiling), and credentials, AI accounts and the tool ceiling are
  the intersection of them all (`secrets/credential-reach.ts`, capped onto the turn in
  `agent/run/decide/turn-premise.ts`). A role card itself decides only the signed-in accounts it speaks through
  (2026-11-18: its shelves and folders moved into profiles, `roles/role-access-step.ts`). Automations, sender rules, inbound links and control tokens name a service in `runAs`; a fire or a link
  task whose service can no longer act is skipped with the reason (`access/service-standing.ts`). Profiles and
  services live on the history volume beside the roster, and a person holding a profile carries its answers written on
  their row, rewritten whenever the profile is saved (`access/access-profiles.routes.ts`).
- Archive is sticky: only a person's message un-archives a conversation. A turn the daemon starts itself (a retry,
  a nudge, an automation's thread) is refused on an archived one (`conversations/actor/conversation-decide.ts`), and a
  thread whose conversation was archived opens a fresh one instead.
- What the daemon owes a turn on any runtime but Claude Code goes on in one step
  (`runtimes/daemon-tools/door-tools.ts doorServed`): an adapter states its arm (credential, model, account, loop, and
  what its MCP client needs of the mounts), and the turn's servers, the daemon's own among them, its secrets, its
  steering and its attached files are added once the arm has agreed to serve, on one lease that ends with the loop. The
  loop attaches its stream, its watchdog hold and its command gate to `request.hooks.relay` when it starts
  (`turn-relay.ts`), and asks a person only through `agent/person/person.ts`: a question card, or the per-tool card of a
  `default`-mode turn. Cursor's MCP client gives up on a call after 60 seconds, so the daemon's servers that wait longer
  than that reach it as custom tools generated from the servers' own listings (`runtimes/cursor/cursor-tools.ts`). A
  turn on a model endpoint has every tool listing rewritten to the JSON Schema subset local servers read
  (`agent/tools/dialect/`).
- An isolated turn's runtime runs in the conversation's mount namespace, where `/work` is its worktree
  (`conversations/worktrees/isolation.ts`). Cursor's SDK agent, which ran inside the daemon, moves for such a turn into
  a runtime process born there (`runtimes/cursor/cursor-host.ts`, `cursor-agent-runtime.ts`); its custom tools, hook
  gate and frames stay in the daemon, reached over the process's IPC channel.
- The data protection page's routes (`compliance/`, contract `compliance.contract.ts`, maintainer and up) read the live
  configuration into plain facts (`facts.ts`) and map them, without I/O, to every outbound data path and the
  technical and organisational measures (`report.ts`), and to the record of processing, the impact assessment draft and
  the measures list in Polish or English (`drafts.ts`, `compliance-text.ts`; `.docx` built by `docx.ts` with
  node:zlib, no library). The public-office preset (`preset.ts`) is a list of items applied only when named, owner
  only; none ever loosens a setting already stricter, and no default changed for it. Applying it and downloading a
  document go through `recordComplianceEvent` (`compliance.routes.ts`), which writes the daemon log until the audit
  trail takes it.
- The unprivileged agent domain (`agentDomain`, `workload/domain/agent-domain-policy.ts`) is a setting kept in the auth root,
  not in the workspace settings, and only the owner may change it. It defaults to `root`, and this build still refuses
  `unprivileged` everywhere it is read (`workload/domain/agent-domain-rollout.ts` lists what is missing). When it is on, each
  turn runs inside a domain the daemon builds (`conversations/worktrees/domain-anchor.ts`): a user namespace whose root
  is uid 1500 on disk, with no capability outside it, plus mount and PID namespaces the daemon owns. The workspace is
  shown to it through idmapped binds, so files it writes stay root-owned on disk. Secrets, `/root`, the daemon's
  sockets and every repository's git metadata are hidden or read-only (`workload/domain/agent-domain-view.ts`). The agent's
  HOME is `/home/agent`, kept on the history volume and refreshed by the daemon before each domain starts
  (`workload/domain/agent-home.ts`). Only Claude Code runs there so far, and a fenced conversation is refused.
- A domain's Bash panes cannot use the root tmux server, so `bin/tmux-run` asks the domain's own pane door instead
  (`terminal/pane-door.ts`), and the daemon opens the window. The pane enters the domain in two steps, so its command
  still leads its own session and the session-based process lookups keep working (`workload/namespace-entry.ts`
  `agentPaneLine`). Each conversation's domain also has a run directory (`agent-run/c-<id>` under the history root),
  bound at the same path inside and out. It is the domain's `/tmp` and the place the daemon hands the turn its command
  files and background job directories.
- Every local turn carries a daemon-issued execution context (`workload/agent-execution.ts`). It ties the request to
  the admitted mode, working directory and namespace, and a runtime refuses a request whose placement does not match.
  Helpers and runtimes that cannot run in a domain yet refuse unprivileged execution rather than run as root. A
  refusal at admission (`agent-domain-refused`) keeps the queued message, since nothing ran. The domain, its view, the
  agent's HOME and a pane opened through the door were run in a throwaway container on omen (2026-10-08): the agent
  writes the workspace as root-owned files, cannot read the masked secrets, `/root` or the daemon's `/proc`, and its
  pane leads its own session on a real terminal. Inside the domain the repositories' git metadata is read-only, so
  `git status` and `git log` work and `git commit` does not. A full turn on a runtime has not been run there yet, and
  never belongs in this running sandbox.
- A fenced conversation (started by a member who holds areas) runs in a bubblewrap sandbox instead
  (`conversations/worktrees/turn-sandbox.ts`): an unprivileged user with no capabilities, its own pid namespace, and a
  filesystem holding only the system, its own checkout with every `.git` pointer masked, its own session store and a
  private home. Its processes join through the same `nsenter` helpers as everyone else's
  (`workload/namespace-entry.ts`), and its Bash panes run on a tmux server inside the sandbox. It shares the container's
  network for now. A fenced turn on a runtime other than Claude Code, on a runner, or in a container where the sandbox
  cannot be built, is refused.
- While conversations can be private (`conversations/seal/seal-jail.ts`: the house rule is not `everyone`, or one is
  still sealed), every other root-mode turn runs in that sandbox too, fenced to the whole workspace
  (`agent/run/placement/jail-placement.ts`, `turn-sandbox.ts` `WholeJail`): every folder writable, git whole, the agent
  token and its own ssh agent, but no `/history` beyond the engines and the git directories, no workspace secrets or
  identity files, and a session store of the conversation's own (`sessions/jail-store.ts` moves its session in and out).
  A shell a person opens from the editor starts in a sandbox of its own then (`terminal/shell-jail.ts`). Otherwise
  nothing about a turn or a shell changes.
- A conversation acting for anyone but the owner and Full access members (`access/invitee-turns.ts`: a person below
  maintainer, someone the roster no longer names, a bot whose steward is either) runs each turn, and each watch check it
  arms, in that same whole-workspace jail whatever the house rule (2026-12-20). People's shells are untouched by it.
- The jail keeps the vault and `/history` off the turn's disk, and git's control files out of its reach
  (`git/jail-guard.ts`): every repository's `config`, `config.worktree`, `commondir`, `hooks`, other
  checkouts' worktree admin dirs and each checkout's `.git` pointer are read-only in it, and every directory on the way
  to one is pinned so it cannot be renamed and replaced. A jailed turn still commits, branches and stashes; it cannot
  change a repository's config, add a worktree or install hooks. The daemon's own git runs no hook and no fsmonitor
  (`@intentic/base/git` `GIT_SAFETY_ARGS`); a commit a person presses in Changes runs the repository's hooks only while
  no turn here can be jailed (`git/attribution/panel-commit.ts`). The jail is still not a hard boundary: the daemon's
  git in a repository the turn creates while it runs, the network namespace it shares with the daemon, panels and
  extension processes remain, as the agent domain's rollout note lists (`workload/domain/agent-domain-rollout.ts`).
- Only the owner's or a maintainer's press of Land turns on the workspace extensions a land carries
  (`extensions/landed-extensions.ts`, the event's `pressed`); a land a landing rule made, a member's own home, or a
  control token's or panel's leaves them waiting for Approve and says so on the conversation's Activity (2026-12-20).
- Extension code never runs in the daemon process; it runs in a supervised backend host and in declared processes.
  Both reach the daemon on one token per extension, held to its manifest's `permissions.daemon` (`auth/grants.ts`),
  and never to a route that decides what stops for a person (`extension: false`: the guardrails' writes, the safety
  policy, the settings, a credential's gate and policy, a card's answer, and every approval), whatever it declares.
  The panel token that repo operator panels hold reaches no route that returns a stored secret, a code, a session or a
  sign-in, or administers the sandbox for its owner (`panel: false`: the people on it, connections, tokens, links and
  pairings, passkeys, secrets, the settings and safety policy that hold the agent back). A listener provider
  belongs to one extension (`extensions/listener/listener-state.ts`: the declarer owning the provider's card, else the first
  installed); a second declaration is refused at load and named on its Extensions row, and the listener routes answer
  the owner alone.
- Claude Code hooks the owner has not approved in their exact form never run (`guard/hooks/settings-hooks.ts`,
  `guard/hooks/hook-approvals.ts`, applied by `agent/run/harness/settings-hook-gate.ts`): a turn hashes the hooks in the
  user and project settings, in skill, subagent and command frontmatter, and in every plugin it loads that the image
  does not ship (plugin connections, git-installed and workspace extensions, role kits, plugin folders among the
  skills, plugins the settings enable), with the bytes of every script a hook names and of all of a hooks module's
  code (`guard/hooks/plugin-hooks.ts`); the settings' `enabledPlugins` and `extraKnownMarketplaces` are in the digest too.
  A digest not in the approvals ledger runs the turn with `disableAllHooks`, which also keeps every plugin's hooks
  module from loading, and files a request whose card says what each module does, read once per digest by the pinned
  CLI's `claude plugin validate --json` (`guard/hooks/plugin-modules.ts`; a failed read says so on the card and holds
  nothing up). A plugin with no hooks and no module adds nothing, and a set with no plugin in it hashes as it did before
  plugins counted. Only image-baked plugins are exempt (2026-10-04: a git-installed extension's or plugin's pinned
  commit says what was cloned, but its checkout sits under `/work/.intentic`, which every turn can write, and an
  extension's install review covers its declared powers, not its hooks module).
- An approval queue item runs only on a yes the owner gave to exactly what it holds (`approvals/approval-decisions.ts`):
  approving through the route records `{digest, approvedAt, approver}` in `/history/approval-decisions.json`, the
  digest covering every field the executor acts on and the bytes of each media file. The queue itself sits in
  `.intentic/config/approvals/`, which agents write, so an item an agent marked approved, or changed after the owner's
  yes, is failed with the reason instead of run, and a yes is spent by the run it allowed. Spending is a compare-and-
  remove in one serialized ledger change (`spendApprovals`), so two passes racing for one item cannot both act on it.
  Only a signed-in maintainer or the owner may approve; the panel and control tokens may propose.
  (2026-11-28) An action its filer marked `cosign` may be approved with the person's own passkey
  (`approvals/approval-cosign.ts`): `POST /approvals/{id}/passkey` answers the request, whose challenge is the digest of
  this sandbox, the item and its performer's digest, and the approve carries the assertion, which the passkey
  ceremonies check like a sign-in's. The co-signature is kept in the ledger beside the yes and handed to the performer;
  a `required` item is refused a plain yes.
- An action naming a `performer` (e-urzad's office acts) never reaches a turn: once its yes is spent, the executor hands
  it to that extension's backend through the backend host's `POST /approvals/<id>` door, which no `/x` route, panel or
  agent token reaches (`approvals/approval-performers.ts`), with the yes, the item as approved and the action rules as
  the daemon reads them. The extension recomputes the digest over what it is about to send and answers done, refused or
  uncertain; an uncertain one is failed and never retried by itself, and each hand-over is an `approvals.performed`
  audit record (2026-10-15: until then a turn ran the extension's command, which could only read the agent-written
  item to decide whether it was approved). Agents still run as root, so this holds against a turn that cannot reach
  `/history` or the host process, not against one that tampers with them.
- A post whose platform's card declares `channel.publish` (2026-11-26; the Discord bot's) goes the same way: once its
  yes is spent, the executor hands it to that card's extension through the same door, to `api.approvals.publish`, when
  its target matches the card's pattern and it attaches nothing (`approvals/post-channels.ts`). Every other post goes to
  a turn, whose brief adds what each platform's card says about posting there (`channel.posting`). Until then the
  daemon posted to Discord itself through the gateway (`approvals/direct-publish.ts`), from a table naming Discord.
- An automation whose target is `{ kind: "extension" }` (2026-11-26) runs no model: after its admission, check and holds
  it is handed to the handler the extension's backend registered, through the backend host's `POST /fires/<id>` door
  (`extensions/backend/extension-fires.ts`), and only an automation that extension saved itself, for a handler its
  manifest declares, reaches it (`automations/watch/extension-target.ts`). A fire its backend cannot take now is owed in
  `/history/extension-fires-owed.json` and tried again with backoff, and at the next boot, until it is taken or a day
  has passed; a later fire of the same automation replaces it and counts it.
- Bug-report intake, grouping, the inbox and escalation are the issues extension's backend (2026-11-26; this daemon's
  `issues/` until then): the reporter and the report door are its public routes (`/door/intentic.issues/…`), its wakes
  go through its own `issues` listener, which declares `strangers: "report"`, and Investigate starts a turn as the
  person who pressed it. The daemon keeps only account routing's half: a report another sandbox of the account sends is
  admitted at `POST /account/report` and handed to that backend's `account-report` handler through the fires door above
  (`account-routing/account.routes.ts`), or answered 503 for the sender's outbox to keep. The intake's old public paths,
  out in customers' pages, are forwarded onto the extension's door with the key and proof the old SDK put in the body
  moved to where the door reads them (`extensions/backend/moved-doors.routes.ts`).
- The Visitor chat is the visitor-chat extension (2026-11-26, this daemon's `webchat/` until then; built in until 2026-12-14,
  installed from the registry since): the widget,
  a chat's settings, the message with its answer streamed back and the poll for later answers are its public routes
  (`/door/intentic.visitor-chat/…`), and a message wakes its automation through the extension's own `webchat` listener,
  which declares `strangers: "visitor"`. A reply its visitor's stream did not carry (a held wake let, a person writing
  as the agent) is delivered to that listener's gateway like any channel's, which keeps the visitor's outbox: the
  listener outbox and "speak as the agent" know no provider by name. The daemon keeps one door for it,
  `POST /listeners/<provider>/identity` (`extensions/listener/visitor-identity.ts`), which verifies a signed-in
  stranger's Google ID token against the site's own client id and says whether the address is the owner's or a
  member's, for a listener strangers reach, so the roster never reaches an extension. The `/webchat/…` paths, in every
  pasted snippet, are forwarded onto the extension's door, a proof of work the old widget put in the body moved to
  where the door reads it (`extensions/backend/moved-doors.routes.ts`).
- A watch's source of a kind an extension declares (`contributes.watchKinds`, 2026-11-26; the connectors extension's
  `npm` and `github-release`) is checked by that extension's backend through the backend host's `POST /checks/<id>`
  door (`automations/watch/contributed-check.ts`), handed its parameters, what the last pass saw and the gateway
  addresses of the extension's own cards the kind names, narrowed by the automation's role. A page (`url`) is checked
  here (`automations/watch/watch-sources.ts`). A kind whose extension is off records an error run naming it, every check,
  until it is back; a backend that is down is a check that did not pass this time.
- The Apps view's native apps (`native-apps/`, 2026-12-21) are one read, GET /apps, merged from every source at once,
  each held to a deadline: the sandbox's own Linux apps (`sources/debian-source.ts`), the owner's computers through their
  machine agents (`sources/device-source.ts`), and each enabled extension declaring `contributes.appSources`, asked
  through the backend host's `POST /apps/<id>` door (`sources/extension-sources.ts`, `api.apps.serve`). A source that
  fails or is slow is named in `sources[].problem` with its last good answer standing, and the rest still draw; what a source says on another's behalf, or
  for a place that is not there, is dropped. A press (install, install from a file, open, stop, remove, cancel, lift, fix)
  goes to the source that offered what it names, and publishes the `apps` runtime domain; while any job has not ended,
  a read publishes it again 1.5 seconds later, so an open view follows the job.
- A plugin connection is pinned like an extension: its install resolves the branch or tag it names to a full commit,
  stored as `commit` (`CapabilityHandler.installed`), and re-applying the stored entry checks that commit out again.
  Adding it anew is the update.
- The agents' browser router (the next item) reads the page around each call as well as relaying it
  (`browser/tools/page/page-feedback.ts`), so a step costs less of the agent's context and says what it did.
  `browser_snapshot` takes `mode` (`interactive`: only controls, with refs, names and values, under the headings,
  dialogs, forms and frames that tell them apart; `full`: everything), `query` (the lines holding a text, under their
  ancestors) and `maxChars`, all cut in the router from the YAML upstream returns (`snapshot-views.ts`). A plain
  snapshot over 30,000 characters answers with its interactive form, cut at 30,000, and the whole tree is saved beside
  the screenshots: Wikipedia's "Computer" article went from 539 KB to 30 KB, a GitHub repository page from 52 KB to 12
  KB, Hacker News from 44 KB to 8 KB. Every action (click, type, form fill, select, key, hover, navigation, drag,
  drop, upload, dialog answer) gains a `### Changes` section that compares the snapshot after it with the router's
  last one of that tab, ref by ref (`snapshot-changes.ts`): what appeared (a dialog with its text and buttons), what
  went, what changed name, value or state, elements re-rendered under new refs, where focus went, or one sentence
  saying nothing changed; a new document is outlined by what can be acted on instead. Upstream takes no snapshot after
  a plain type, a form fill or a key other than Enter, so the router takes one. A click, hover or drag on an element
  something covers fails in about a second naming the cover, where it used to wait out the 30 s action timeout
  (`covered-click.ts`): the router hit-tests the element's centre through `browser_evaluate` first, and a cover that
  moves, animates or looks like a loading screen still gets the action's own wait. (2026-11-30: @playwright/mcp 0.0.83
  has no incremental snapshot to use instead, its `--snapshot-mode` is only `full` or `none`. The hit test reports by
  throwing, because upstream waits its 350 ms settle after a function that returns and none after one that throws, so
  a click on an uncovered element costs what it did before, about 380 ms.)
- The agents' browsers (`browser/tools/`) are Microsoft's @playwright/mcp behind one router in the daemon, the
  `browser` server: a call naming no `account` acts in `web`, credential-free (`--isolated`, no profile), and one
  naming an account in that signed-in profile owner's own backend. A turn with no signed-in account lists no `account`
  parameter at all, and a role without `web` must name one on every call. (2026-12-19: `web` and `browser` were two
  servers listing the same 34 tools, about 16k tokens of schemas on every Claude Code request; one server with the
  account as a parameter costs about 5.8k, `tool-notes.ts` saying each sandbox fact once, on the tool it concerns, and
  the parameters every action shares in a few words.) Each backend is
  headed on an X display of its own (`browser/cast/display.ts`) and holds it for its whole life, not its Chromium's: a
  `browser_close` ends Chromium, and the backend launches the next one on that same display, so the release the closed
  session sets off waits until the backend exits (`holdDisplay`); a backend whose display died anyway is replaced on its
  next call. A display's screen is shared memory, 35 MB of it, that Xvfb leaves behind when it ends, so the kernel is told
  to free it with the server (`browser/cast/screen-memory.ts`). Every one renders in software, on purpose: the GPU-selecting environment a `--gpus` sandbox carries
  (`LD_LIBRARY_PATH`, `MESA_*`, `VK_*`, …) is dropped, WebGL runs on ANGLE/SwiftShader and Vulkan may open only
  Chromium's own SwiftShader driver (`browser/sessions/rendering/software-rendering.ts`). `web` also offers WebGPU, on a SwiftShader
  fallback adapter, and carries no stealth script: it reports the SwiftShader it renders on. The signed-in profiles keep
  their per-owner disguise (`fingerprint.ts`, `stealth.ts`) and no WebGPU, as desktop Linux Chrome has none. An action
  waits 30 s and a navigation 60 s, since a software-rendered game frame takes seconds; one call is cut off at 5 minutes.
  The router adds what upstream's tool descriptions cannot know (`tool-notes.ts`): frame times measured here are the
  container's CPU, never the owner's GPU; `browser_run_code_unsafe` is a Playwright `async (page) => …` function with no
  Node in reach; and a `file://` navigation is refused before any browser starts, with the way to serve the files over
  http instead. (2026-11-03: `web` used to carry the stealth script, and agents read its seeded GPU name as the hardware
  a game ran on. `file://` stays off rather than turning on @playwright/mcp's `allowUnrestrictedFileAccess`, which has no
  `/work` scope and lifts its limits on uploads and written files too; WASM and WebGPU need an http origin anyway.)
  Every backend runs with `--caps vision` (`BROWSER_CAPS`, which the tool-list probe and its cache key carry too), so the
  mouse tools that take viewport CSS pixels (`browser_mouse_click_xy`, `_move_xy`, `_drag_xy`, `_down`, `_up`,
  `_wheel`) sit beside the ref-based ones: a canvas, a WebGL game, a map or a chart has nothing in its snapshot to
  click. A screenshot at its default `scale: "css"` is in that same space whatever the screen's pixel ratio, so the
  router replaces upstream's "you can't perform actions based on the screenshot" with when to use coordinates and when
  refs, and says each viewport shot's size beside it, since a window on a large screen reaches a model scaled down.
  `annotate: true` on `browser_take_screenshot` (`browser/tools/vision/annotated-screenshot.ts`) takes the backend's
  snapshot with `boxes: true`, measures elements inside iframes with Playwright's `boundingBox` (the snapshot's boxes
  are in each frame's own viewport), takes the screenshot and paints a numbered outline on each visible interactive
  element onto the picture itself (`label-painter.ts`, in the privacy mask's 5x7 lettering), with a legend line per number:
  `[n] role "name" ref=eN @x,y`, the centre in viewport CSS pixels. (2026-11-30: before, clicking a canvas meant
  writing Playwright into `browser_run_code_unsafe`. The labels are painted on the PNG rather than drawn in the page as
  agent-browser's `screenshot --annotate` does, so a page's CSP, a top-layer dialog or a call that fails midway can
  neither hide them nor leave them behind.)
- A signed-in profile opens in one Chromium at a time, and `browser/sessions/sharing/agent-browsers.ts` decides whose.
  Its owner's window ends any agent's browser on it at once (`profile-takeover.ts`). Another agent's call waits up to
  40 s, gets it once the first has left it unused for 2 minutes, closed it or ended its turn, and is otherwise told
  which conversation has it. An agent whose browser was closed for somebody else hears so on its next answer.
- The `browser` server also drives a Chromium-based app the agent started in this sandbox, such as an Electron app on
  its desktop (`browser/tools/apps/app-attach.ts`), in place of `web`. `browser_connect` with the app's DevTools port
  (it was started with `--remote-debugging-port`) brings up one more backend, `--cdp-endpoint` to the app's browser
  socket, and every `browser_*` call naming no `account` goes there, so the app is read as a snapshot and acted on by
  ref; a call naming an account still acts as it. `browser_disconnect`, a
  `browser_close` or the turn's end ends that backend and never the app: an attached @playwright/mcp only disconnects
  from a browser it did not launch. Only loopback is accepted, and never a port of the sandbox's own browsers (an
  owner's window, or a Chromium an @playwright/mcp backend launched, told by the listener's process ancestry): a
  signed-in profile's DevTools port is on loopback too, and `web` attached to it would act as an account no grant gave
  the turn. (2026-12-08) The one exception is the owner's own browser on their screen (below, a listener started with
  an `--user-data-dir` under `.intentic/local/browser/_on-screen-*`), which is attached through a site filter, see there.
- Every browser window the daemon lists, an agent's or the person's own, is one record (`browser/state/`), and each
  change to it raises its `seq` and goes two ways: to the browsers list on the runtime feed's beat, and at once, whole,
  to that window's view sockets as `state` (browser-wire), so the tabs a viewer draws and the picture it shows agree.
  Which tab is in front is asked of Chromium itself (`front-tab.ts`'s DevTools list), by one reader per window
  (`front-reader.ts`): when a tab opens or closes, when an agent's browser call returns, and every 2 s while someone
  watches. A person's pick is brought in front for every viewer and told at once. (2026-11-18: before, each viewer
  polled Chromium once a second on its own, and the list called the tab that last navigated the active one, so a tab
  loading behind the others took the strip while the picture stayed put. A page cannot say whether it is in front:
  Playwright's focus emulation keeps every tab "visible".)
- A window's tabs are drawn by the editor, so what a browser's own strip knows is the daemon's to say
  (`browser/tabs/browser-tabs.ts`). The tab order is the daemon's (`tab-order.ts`): Chromium's own strip is never
  seen, so a drag moves a tab in the window's record and every viewer, and the restore, agree. Each tab carries its
  site's icon as a data: URL of at most 4 KB (`favicons.ts`, `page-favicon.ts`): the address Chromium settled on
  (`faviconUrl` on its DevTools list), fetched through the tab's own network stack (`Network.loadNetworkResource`),
  so the person's browser never asks a third-party origin for anything; a multi-size .ico gives up its 32-pixel
  picture, and icons are cached by address. A connection has no tab to ask, so the Connected list's icons
  (`GET /capabilities/icons`, `capabilities/icons/site-icons.ts`) are fetched by the daemon itself, with no cookie: a browser
  session's site and an identity's mail provider, once per site, under the public-address guard of the MCP sign-ins.
  A running window keeps the tabs it closed, newest first
  (`closed-tabs.ts`), and Reopen closed tab brings one back at the place it had. The person's own window loads a tiny
  extension (`tab-helper.ts`) the daemon drives over CDP, for what CDP cannot say or do: whether a tab plays sound,
  muting it, a copy and a reopen that keep the tab's back and forward (Chromium's own `chrome.sessions`, which
  records tabs the daemon closes over CDP like any other). Without it (a Chromium that refuses `--load-extension`)
  there is no sound indicator, and a reopen or a copy opens the address fresh.
- The person's own window comes back as it stood after an end nobody asked for (a daemon restart, a sandbox update,
  Chromium crashing): its tabs, in order, with the same one in front, kept in `.intentic/local/browser/_own.tabs.json`
  (`own-tabs.ts`) as they change. Only the tab in front loads; the rest stand as where they were and load when first
  picked. Closing the window on purpose forgets them. Chromium's own restore stays off (`forgetTabs` clears its
  Sessions directory on every start): it reopened every tab unasked beside the one asked for, with the picture on a
  tab the strip had not selected (2026-10-08). Agents' windows are never restored.
- What a window does besides its pages is drawn by the editor, since Chromium's own chrome for it is never in the
  picture, and answered by the `browser` routes (`browser/window-tools.routes.ts`); a window's state carries what is
  pending. Downloads (`browser/downloads/`): the person's own window saves every file into its profile's folder
  (`.intentic/local/browser/<profile>.downloads/`, a week, 2 GiB and 100 files) through `Browser.setDownloadBehavior`,
  and each is fetched onto their computer behind a five-minute ticket (`GET /browser/downloads/file`) or copied into a
  workspace folder, never `.intentic/` or a `.git`. An agent's window keeps @playwright/mcp's own download handling,
  which its tools read. Uploads (`browser/uploads/`): a file input's chooser is intercepted and held for the person's own
  picker; what they pick or drop on the page goes up to a temp folder (`POST /browser/uploads`, 2 GiB a file, 8 GiB in
  all, kept a day) and is set on the input, or dropped at the point with `Input.dispatchDragEvent`. Permissions
  (`browser/permissions/`): a script every page runs first wraps the asks (notifications, location, clipboard,
  camera and microphone) and reports them through a DevTools binding; the person answers in the editor, the answer is
  kept per site (`.intentic/local/browser/<profile>.permissions.json`) and set on Chromium with `Browser.setPermission`
  each time a window starts, since a DevTools override lasts only as long as the session that set it. There is no
  camera or microphone, so a page asking is told none is there. DevTools (`browser/devtools/`): Chromium's own frontend
  and the page's socket are proxied from the window's debugging port behind a ticket in the path, which the editor frames.
- Where each browser profile has been is an index of its own (`browser/history/`): `_own` for the person's window,
  `web` for the agents' credential-free browser, an account's id for its signed-in one, never mixed. The daemon feeds it
  from every navigation it watches (`browsing-feed.ts`, called as a window's record re-reads a tab): an address change
  is a visit, typed or followed as Chromium's own navigation list says (an address sent from the editor's address bar
  arrives as `Page.navigate`, which Chromium records as typed), and a results page of one of the address bar's engines
  is also a search term. A persistent profile is seeded once from Chromium's own `Default/History`, read from a copy
  taken with its write-ahead log (Chromium holds the file open, and its newest writes sit in the log), never written.
  Each page keeps its counts and its newest ten visits, from which frecency is computed; one file per profile under
  `.intentic/local/browser/_history/` (`browsingHistoryDocument`), saved two seconds after a change and at once after a
  forget. `GET /system/browsing/history` answers the best 5,000 whole, then, given the cursor of an earlier answer, only
  what changed since: forgotten addresses as tombstones, and a forgotten stretch of time or everything as a new
  generation that older cursors miss. `GET /system/browsing/suggest` asks the chosen engine (Brave, Google,
  DuckDuckGo, Bing, Kagi; the `searchEngine` setting is the editor's to pass) from the sandbox's own address with the
  person's browser's languages, cut off at 1.5 s and answered as nothing rather than an error, and cached ten minutes.
  The address bar's ranking is the editor's, on every keystroke.
- Bookmarks are a tree per profile too (`browser/bookmarks/`): the bar and the other bookmarks as two fixed roots, folders
  and pages in the order the person put them, each page's icon as the tab carried it when it was kept. A persistent
  profile is seeded once from Chromium's own `Default/Bookmarks` (read, never written; the bar's to the bar, the rest to
  the other bookmarks, Chromium's own pages left behind). One file per profile under `.intentic/local/browser/_bookmarks/`
  (`bookmarksDocument`), saved whole after every change before it is answered, changes queued one at a time per profile.
  The `bookmarks.*` group lists the whole tree and adds, edits, moves and removes; a folder cannot go inside itself and
  the roots stay put. Every change is pushed as the `bookmarks` runtime domain, so every star, bar and manager moves at
  once. Like the profiles around them they do not travel in a bundle.
- The routers also answer a tool of their own, sent to a backend as its own tools: `browser_webmcp_call`
  (`webmcp-call.ts`). The ChatGPT kit's tools, which `browser` listed beside it until 2026-11-26, are the
  [chatgpt](../../_extensions/chatgpt) extension's, reaching an account's browser through the extensions' browser door.
- The sandbox has a desktop of its own (`desktop/`): one more virtual X display beside the browsers', 1280×800 with
  openbox on it, for programs with a window and no other way in. A turn whose role may drive a browser and run programs
  (its `browser` and `shell` powers: `open` starts any program) mounts it as the `desktop` server beside the browser
  routers (`browserServersOf`), and drives it through
  [desktop-automation](../../_devices/desktop-automation)'s screen tools, the same ones a connected machine serves. Its
  controls are read by name as a device's are: `ui_elements` lists a window's controls with refs, `ui_act`
  acts on one without the pointer, `input` clicks one by its ref (`element`), and `screenshot` with `marks` numbers the
  window's controls on the image with a legend of those refs, all through cua-driver over AT-SPI; where the desktop
  has no reader they say so, and coordinates still work. The owner watches and drives it at `GET /system/desktop-view`, which
  names castd's media socket as the browser view does; driving it holds it, and the agent's input is refused until they
  hand it back or close the view. `GET /system/desktop`
  says whether it is up and how many windows are open on it, counted off openbox's client list by one `xprop -spy` and
  pushed as the `desktop` runtime domain: the editor tiles it while a window is open, and says an empty desktop is empty
  rather than showing a black screen that looks like a broken stream.
- **castd is the one live picture of a window** ([`browser/cast/live-view.ts`](src/browser/cast/live-view.ts),
  [`desktop/desktop-media.ts`](src/desktop/desktop-media.ts)). A browser window, an account's sign-in window and the
  desktop are each shown by the [castd](../castd) of their X display, which every image carries at `/opt/castd` whatever
  its profile. A viewer opens the window's own socket with `media=1` and is sent the media socket's path and a token;
  tabs, addresses, dialogs and a phone's shape stay on the window's socket. A window castd cannot show (no display, no
  castd, one that does not come up, a viewer that did not ask for it) is refused with an `error` whose words the editor
  shows, and logged. Until 2026-12-22 such a window was filmed by ffmpeg with xdotool for hands, or photographed over
  CDP. Those paths sized the window their own way, and undid castd's: a window they left out of fullscreen had its castd
  exit and start again without end.
- (2026-11-30) **A window's controls on that desktop, not only its pixels** ([`desktop/desktop-bus.ts`](src/desktop/desktop-bus.ts)).
  With the display come a session D-Bus and the AT-SPI accessibility bus, in `/tmp/.intentic-desktop-<N>/`, under one
  supervising shell that waits on the X server and takes them all down when the display goes. The desktop's own
  `Desktop` gets the image's cua-driver (`/opt/cua-driver/cua-driver`, pinned by the browser pack) as
  `INTENTIC_CUA_DRIVER`, so its `elements`, `element` and `elementAct` read and act through AT-SPI. GTK 3 and 4,
  Chromium and Electron need nothing but `DISPLAY` to be read, since the bus's address is on the root window. Qt joins
  only with `DBUS_SESSION_BUS_ADDRESS`, so `open` and a repository's run pass it, and the tool text gives the agent's
  shell the same prefix (`desktopShellPrefix`). Rejected: dbus-x11's autolaunch, which would have given every display a
  bus, the browsers' included, and which in a test started a second accessibility-bus launcher that took over the
  first's socket. A program started before the bus came up, such as one left on a desktop adopted from an older
  daemon, stays unreadable until it is started again.
- `on-screen <command>` can also show native Wayland apps on the physical screen of the computer the sandbox runs on,
  through `/run/intentic/screen/wayland-0`. Two hosts put a socket there: a Windows PC running Intentic's engine
  (2026-12-22; WSLg's Wayland folder, so the app is a Windows window; [_hosts](../../_hosts/README.md#sandbox-windows-on-a-windows-pc)
  says what that shares), and Intentic OS desktop edition unless the owner denied this sandbox (System settings, Sandbox
  windows). It is what the Apps view opens an app in by default, with a Browsers tab for the rest ([below](#the-apps-views-linux-apps-2026-12-21)).
  On Intentic OS the host mounts its per-sandbox security-context directory read-only when creating or recreating a
  runc container, and its screen service keeps a socket there until the owner denies it; Kata VMs cannot use
  the socket. The launcher unsets `DISPLAY` and `WAYLAND_SOCKET`, selects Wayland for GTK, Qt, SDL, Firefox and
  Electron, has Electron start as root without its own sandbox (without which Discord ends as it starts), and gives the
  app a private writable `XDG_RUNTIME_DIR`. Missing sockets produce a plain explanation;
  it never falls back to another display. Desktop tool descriptions and responses offer this command only while a socket exists,
  and tell the agent to check the app on its own desktop first: the tools cannot see or screenshot the owner's
  screen. Sway labels each window with the sandbox slug in an amber titlebar.
  (2026-12-07) `on-screen --x11 <command>` shows an app that speaks only X11. It starts xwayland-satellite (the
  `xwayland` image pack, built there from a pinned upstream release since Debian trixie does not package it) on an X
  display of the app's own, from `:200` up, above the sandbox's own displays. Satellite's only Wayland socket is
  `/run/intentic/screen/wayland-0`, and Xwayland reaches only satellite's, so every X window arrives at sway as one
  client under the sandbox's security context. The app gets `DISPLAY` and no Wayland socket, with the same GPU release
  as a native app. Satellite stops when the command ends, which takes the display with it, so the app runs in the
  foreground. Rejected: one display per sandbox, which would belong to whichever app started it and be reclaimed with
  that app's process group or turn, taking other apps' windows with it. Without the pack `--x11` names the command
  that asks the owner for it (`environment propose xwayland --pack`).
  (2026-12-22) On a Windows PC the GPU is `/dev/dxg` with Windows' own libraries beside it, there when the owner lent the
  sandbox a GPU: `on-screen` then releases OpenGL's pins and names Mesa's `d3d12` driver, as `gpu-run` does. Vulkan keeps
  its CPU pin, since Mesa has no hardware Vulkan driver for it in the image. WSLg speaks `xdg_wm_base` version 1, which
  the `xwayland` pack's satellite is patched to accept.
  (2026-12-06) Such an app draws on the computer's GPU. The host passes a sandbox that may draw its render nodes
  (`/dev/dri/renderD*`) and a `/dev/shm` sized from its memory cap, where Docker's default is 64 MB; measured on z440
  on 2026-12-06, those two, not the socket, were what kept Chromium there from native frame times and key latency,
  and without the node it had no WebGL (`_hosts/README.md`, Sandbox windows). So when a render node the caller can open
  is there, `on-screen` takes off the software-rendering pins the entrypoint sets for every process (`gpu-run
  --software-env`), each only while it still holds the sandbox's value, and the app gets Mesa from the browser pack (EGL,
  GL, GBM and VA-API). Vulkan is the `vulkan` pack's (`image-packs/vulkan.Dockerfile`, 81 MB, so in no published
  profile): with its lavapipe in the image every process's Vulkan is pinned there, and `on-screen` takes that pin off
  the same way (2026-12-07). It keeps the pins while GPU work is paused after a GPU reset, and
  refuses the browser flags `gpu-run` refuses, since this is the GPU the owner's screen draws with. Only container root
  runs `on-screen` today (neither a whole-workspace jail nor an agent domain binds `/run/intentic/screen` into the
  `/run` of its own), and root opens the node whatever its mode; the host's `--group-add` covers a process that drops
  to another user but keeps its groups. A jail (bubblewrap's `--dev`) and an agent domain
  (`workload/domain/agent-domain-view.ts`, a tmpfs mounted over `/dev/shm`) each have a `/dev/shm` of their own, with
  the kernel's default size and charged to the same memory cgroup, so `--shm-size` sizes neither and neither had the
  64 MB limit. The app's sound reaches the owner's speakers through the sandbox's own PulseAudio and a FIFO the host
  plays as one stream (the audio-pulse entry above), never through a socket of the owner's sound server, which PipeWire
  1.6 cannot make safe against a hostile client (`docs/architecture/os.md`).
  (2026-12-07) The owner starts these apps pinned to their screen's bar too (2026-12-08; a launcher there until then).
  `system.screenApps` (`GET /system/screen/apps`) lists the graphical apps installed in the sandbox from their
  freedesktop desktop entries (`desktop/screen-apps.ts`, read by desktop-automation's `linux/desktop-entries.ts`): the user's own
  `~/.local/share/applications` first, then
  Flatpak's exports, then `XDG_DATA_DIRS`, where the first file of an id decides it, so a user's copy with `Hidden=true`
  takes the system's off. Entries with `NoDisplay`, `Hidden`, `Terminal`, `OnlyShowIn` or a `TryExec` that is not
  installed are left out. Each carries its icon as a data: URL (hicolor at 128 px down to 32 px, scalable SVG, then
  pixmaps; PNG and SVG only, 96 KB at most). The sandbox's own Chromium, which Playwright installs with no entry, is
  offered as `_browser` unless an installed Chromium has an entry of its own. The answer also says whether the
  sandbox may draw now (its socket is there), and (2026-12-08) names `browser`, the app a web link opened anywhere on
  Intentic OS goes to: the first drivable app listed, so `_browser` whenever it is offered, and null when no app is a
  browser. `system.launchScreenApp` (`POST /system/screen/apps/{id}/launch`) runs the entry's Exec, with its file and
  URL field codes dropped, through `bin/on-screen` in a process group of its own, so the app outlives a daemon restart.
  While the sandbox may not draw it refuses with a sentence (412). An app that ends within 1.2 s with an error, such as
  an X11-only app or a flag `on-screen` refuses, is reported with its last words (502); one that ends cleanly in that
  time handed its window to one already open, and counts as started.
  (2026-12-08) With a `url` (http or https, checked by the route and again where the argument is made), a drivable
  browser opens that page: the url is its last argument, after every flag `on-screen` adds, and no shell reads it. A
  Chromium already running on that profile takes the url as a new tab, and the process started for it exits 0 at once,
  the clean hand-over above. Any other app is refused a url with a sentence (400).
  Both routes are maintainer-floored and reach no control token. The app's output goes to
  `$TMPDIR/intentic-screen-app-<id>-<random>/output.log`, a new directory each start, swept a week after its last line.
  (2026-12-07) **The agent can drive a browser it shows there.** `on-screen` starts a Chromium-family browser
  (`chromium`, `google-chrome`, `brave`, `microsoft-edge` and their channels, matched on the command's file name;
  `on-screen chromium` is Playwright's build when no `chromium` is installed) with a profile of its own at
  `.intentic/local/browser/_on-screen-<browser>/`. That folder is persisted with the workspace beside `_own`, watched by
  nothing, and covered by the app-state snapshots, and a running browser holds a snapshot restore until it is closed.
  It also passes `--remote-debugging-port=0`, so Chromium picks a loopback port and writes it into the profile's
  `DevToolsActivePort`. `on-screen --devtools` prints `<browser> 127.0.0.1:<port>` for each such browser still running
  (Chromium holds the profile's `SingletonLock` while it runs), and the `browser` server's `browser_connect` attaches to
  that port, so the agent reads and acts on the window the owner sees, by ref. The browser also gets Wayland
  (`--ozone-platform=wayland`), `--no-sandbox` as root as every browser here does, and no first-run prompts.
  (2026-12-08) With the `--no-sandbox` it adds `--test-type`, and to Playwright's own build (a `chrome` under
  `ms-playwright`, which is Chrome for Testing) `--disable-infobars`: without them every window opens under a bar
  warning of an unsupported flag and another, which cannot be closed, saying the build is only for automated testing
  (CfT 156, checked by screenshot). Any of these flags the caller passes is left as given. Electron apps and Flatpak browsers get none of it. That is the one
  thing on the owner's screen an agent can read or drive: the desktop tools' text says so only while the socket is
  there (`desktop/on-screen.ts` `ON_SCREEN_BROWSER`), and the port reaches that browser's windows inside the sandbox,
  never the compositor.
  (2026-12-08) **That browser keeps its files in the workspace.** Before it starts a browser on a profile it manages
  (not a caller's own `--user-data-dir`), `on-screen` makes `$WORKSPACE_ROOT/Downloads`, writing a `.gitignore` of `*`
  into it when it makes it, so a repository at the workspace root never sees a download. The editor's explorer lists
  the folder and its files though git ignores them (`explorerFilter.ts` `isDownload`). Into the profile's `Default/Preferences` it merges
  `download.default_directory` and `savefile.default_directory` (that folder), `download.prompt_for_download` (false)
  and `selectfile.last_directory` (the workspace root), keeping every other key, and only while no browser holds the
  profile, since Chromium rewrites the whole file as it ends. A Preferences that is not JSON is left as it is, and the
  browser starts all the same. It also adds the workspace and Downloads to GTK's file-chooser bookmarks
  (`$XDG_CONFIG_HOME/gtk-3.0/bookmarks`, `~/.config` by default), once each, so an upload's chooser offers both in its
  sidebar. So a download saves without asking where, and the owner changing these folders in the browser's settings
  lasts until its next start.
  (2026-12-08) **Off until the owner allows a site.** What the owner signs into in that window is theirs, so
  `browser_connect` recognises that browser by its listener's `--user-data-dir` (an `_on-screen-` profile under
  `.intentic/local/browser/`, `apps/screen-browser-gate.ts`) and refuses it while the owner's list is empty or paused.
  The list is `{ paused, sites: [{ site, addedAt }] }` on the auth root (`screen-browser-sites.json`, mode 0600), read and
  written only by the owner (`GET`/`PUT /system/screen/browser-access`, owner floor, no agent, panel, extension or
  control token) from the editor's Access ▸ Allowed, "Sandbox browser on your screen". The answer's
  `opened` (2026-12-23) says whether an `_on-screen-` profile exists, and the editor draws the list only then, or while
  a site or a pause stands. A site is a host and its subdomains
  (`www.` dropped; no public-suffix list is a dependency here, so `github.io` would cover every Pages site under it).
  With a site allowed, the agent's backend connects not to the browser but to a CDP proxy the daemon runs on loopback
  for the life of the attachment (`apps/site-filter-proxy.ts`, rules in `cdp-site-rules.ts` and
  `site-filter-verdicts.ts`). The agent sees only page targets on allowed sites (with their frames and workers) and the
  blank pages it opened; `Target.createTarget`, `Page.navigate`, `Target.attachToTarget` and history jumps to any other
  site are refused with a sentence that names the site and where the owner allows it, and says not to retry. A page it
  holds that navigates off the list is detached (`Target.detachedFromTarget`, and a note before the next tool answer),
  and the owner's change of list reaches a running filter at once: a removed site's pages are taken away, an added
  site's offered, a pause takes everything. Browser-wide reads and acts (`Storage.*` cookies and quotas,
  `Network.getAllCookies`, downloads and permission grants, the service worker and extension domains, certificate
  overrides) are refused, and `Browser.setDownloadBehavior` is answered without touching the owner's setting. Each page
  the agent holds wears a small marker the owner can see ("An agent of <sandbox> is using this page"), drawn from the
  proxy's own session in an isolated world inside a closed shadow root, and erased when the agent lets go.
  This is a consent gate on the agent's tools, not a containment boundary: agents run as root in the same container,
  so one set on it could read the profile from disk, reach the browser's port directly, or edit the list's file. It
  keeps an agent that follows its tools from wandering into the owner's other sign-ins, and shows the owner what it
  touches; it does not stop one that sets out to get around it. Cross-origin frames Chromium keeps in the page's own
  process are reachable through that page's session, and a navigation the owner starts can be read for the moment
  before the filter detaches it.
- Every MCP server the daemon hosts for a turn (its browser routers, the machines and browsers it was granted, its
  extension cards' endpoints, the desktop) is a mount at one door, `ALL /mcp/<name>` (`agent/tools/turn-mounts.ts`). Each
  turn holds a bearer of its own, leased the names it mounted and forgotten when the turn ends, and the door refuses
  any name that turn's lease does not hold, so two turns of one conversation running at once never reach each other's
  mounts. An ACP agent's warm session keeps the MCP config it was opened with, so its turns share the conversation's
  bearer, one live turn at a time, and between turns it reaches nothing. A call is answered in the HTTP exchange that made
  it, however long it takes, except for a runtime whose client drops an exchange at a fixed age (Devin: 120 s,
  `exchangeLimitMs`): its call goes over as many exchanges as it needs, on a stream the door ends in time and the client
  picks up by event id (`agent/tools/answering/resumable-calls.ts`, 2026-12-22). OpenCode (Grok, Gemini) keeps MCP servers per
  directory, not per session, on the one `opencode serve` every conversation shares, so a turn mounts its servers there
  under its conversation's own names and its session's own permission rules show it those and deny it every other
  conversation's (`runtimes/opencode/opencode-mcp.ts`). (2026-09-29: rejected the spawn config, which is fixed at boot and cannot carry
  a turn's bearer, and per-turn names, which change the tool list every turn and throw away the provider's prompt
  cache.) An extension's card-less tool server and its
  agent plugin reach a turn only when the role's `extensions` list grants that extension (absent: every one). `agent/tools/turn-tools.ts` composes these mounts
  with the mcp-kind cards into one `remote` list, which every runtime projects the same way. An extension's tools are
  answered by the backend host from `api.tools.serve` on a route of its own (`extensions/backend/backend-tools.ts`),
  handed the card's settings by the door; `/x/*` refuses a backend's own MCP path, so tools are reached only through
  the door. A card-less server that declares `contributes.tools.inbox` (forge-inbox, product-health, pipelines) is not
  mounted under its own name: every such server a turn is granted joins one `inbox` mount
  (`extensions/turn/inbox-mcp.ts`, 2026-12-19) whose `findings` asks each source's list tool and joins the answers,
  and whose `brief` asks the named source's brief tool, through the same tools door; it carries `onDemand`, so a runtime
  that holds rarely needed servers behind a loader holds it too. The shell's tools door (`POST /tools/<name>`) still
  finds such a server by its own name, which is how `agents ci` reads `main_failures`. The contribution inventory is built once and kept until an extension, the enablement file or the
  capability manifest changes (`capabilities/contributions.ts`).
- OpenCode (version 2, `@opencode/cli`) runs as one `opencode serve` the daemon spawns itself, on loopback with a
  per-boot password, never OpenCode's own shared background server, which would not read the daemon's environment
  (`runtimes/opencode/opencode-serve.ts`). Its one event stream is opened at boot and read once: it answers every
  session's permission asks and hands each turn its own session family's events (`opencode-events.ts`). A stream that
  drops while the server runs is opened again, and each turn reads back what it missed. Every shell command is asked
  about, so it reaches the owner's rulebook, and a `default`-mode turn puts edits, fetches and commands on per-tool
  cards (`opencode-permissions.ts`). OpenCode's `question` forms become question cards (`opencode-forms.ts`), steered
  messages go in as OpenCode steers, the turn's effort is the session's model variant, and a `/name` prompt runs as
  OpenCode's command. A turn whose system text replaces the base runs on the daemon's twin agents, whose own base is
  blank (`opencode-config.ts`). Failures are coded from OpenCode's own failure types, and a provider retry the turn
  would not outlive, or would wait minutes for, is handed to the daemon's hold and resume (`opencode-failures.ts`).
  A foreground command holds the silence limit while it runs, and a shell left in the background is waited on for 10
  minutes at most (`opencode-turn.ts`). OpenCode compacts as often as the context fills, with no breaker of its own:
  three compactions in a row each within 8 model steps of the one before end the turn coded `context-overflow`, as the
  Claude CLI's own breaker is (`opencode-turn.ts` `noteCompaction`). _(2026-12-14)_ Gemini sessions compacted every
  few steps for 10 minutes to 15 hours without a word or an edit, until the account's weekly allowance ran out. Grok's
  sign-in lives in OpenCode's database, read from disk so asking whether Grok is connected never boots the server
  (`opencode-credentials.ts`). The engine store refuses an OpenCode 1 copy an older daemon installed, and the blessed
  list carries OpenCode 2 under `opencode-v2`, so daemons still on OpenCode 1 never read a 2.x number
  (`engines/engine-descriptors.ts`).
- OpenCode fixes its provider config at spawn, so a Google turn compares the translator's catalog (ids, input
  modalities, reasoning tiers and token limits) with what the running server registered, and restarts the server onto the new list only when it is idle
  (`runtimes/opencode/opencode.ts`). Each Google model is declared with the window and answer size the translator
  publishes (`inputTokenLimit`, `outputTokenLimit`): OpenCode has no catalog row for this provider, and a model declared
  without a window runs as a 200k one, compacting at 170k. A model whose published window cannot hold an agent turn
  (the channel's 16k tab-completion models) is left off the catalog (`runtimes/gemini/gemini-models.ts`). A turn holds the server from setup through cleanup, helpers and Grok sign-in
  included; while it is busy, registered models keep working and a newly listed one asks for a retry. Grok turns
  never read Google's catalog. A failed, empty or stalled read keeps the working registration. The providers OpenCode
  hosts from a route (a ChatGPT plan, Kimi, each Z.ai key, each model endpoint) are written into the same config and
  compared the same way at each hosted turn (`runtimes/opencode/opencode-routes.ts`). Skills need no restart: OpenCode
  reads the skill roots as it opens a turn's directory and watches them after, but its watcher lags a change by a
  moment, so a turn whose roots changed since its directory last ran waits until OpenCode lists the change there; a
  watcher that never delivers gets an idle server restarted (`runtimes/opencode/skills/opencode-skills.ts`).
- Where a model is reached is separate from which loop drives it: `agent/providers/routes/model-routes.ts` answers
  (provider, account, model, loop) with the wire, the URL and bearer, the model id, whose account and allowance the
  turn spends, and which provider the privacy shield keys on. The Claude Code harness's routed credentials, Codex's
  hosted providers (each selected and defined at app-server startup as well as per thread) and OpenCode's hosted entries all come from it; Grok's own
  xAI sign-in and Google's fixed entry on OpenCode keep their own planners. Where providers on one runtime can differ in
  readiness, the health sweep files each pair under `pairHealthKey(runtime, provider)` beside the runtime's answer.
- The translator lists Google models from its built-in catalog, not per account, so it can list a model Google does
  not offer these accounts. Google then answers 404 "Requested entity was not found."; the turn codes that
  `model-unavailable` naming the model (`runtimes/opencode/opencode-agent.ts`), which hides it from the picker for a
  day (`usage/model-refusals.ts`). Nothing predicts this from Google's own model metadata: its ids differ from the
  translator's (`gemini-3.8-flash-tiered` there, `gemini-3.8-flash-high` here, and the latter runs).
- A process the daemon starts is put in a workload class by whoever starts it (`workload/workload-class.ts`,
  `spawnAs`): its niceness, IO class and rank for the kernel's OOM killer, inherited by everything it forks. Builds
  go first, agent runtimes last, children before their parents. Nothing ranks a process by its command line.
- Everything but netd and the daemon runs in the `workload` cgroup leaf, bounded from inside the container since
  2026-11-05 (`system/resources/daemon-cgroup.ts`, the entrypoint, and the formulas in
  `system/resources/memory-records.ts`): a wall below the cap that leaves the daemon its heap, and a swap bound short
  enough that a runaway meets the leaf's own OOM in under a minute instead of paging the machine for hours. The daemon
  names each kill there (`system/resources/cgroup-oom.ts`, from the kernel's log as `kernel-oom-lines.ts` reads it)
  with the owner and job its process scan knew, writes it to `/history/logs/memory-kills.jsonl` beside the kills of netd's
  memory guard, and tells the conversation whose process it was (`agent/tools/jobs/memory-kills.ts`). A turn memory
  killed comes back by `memoryKillPolicy`, one conversation at a time once memory has stayed free, and never by itself
  for the conversation whose process it was (`agent/run/turn/holds/memory-kill.ts`).
- A heavy program (a build, a test run, a typecheck) is recognised by what it is as it starts, not by the words of
  the line that started it: the daemon hands every agent command the table (`workload/heavy-commands.ts`,
  the shared rules in `@intentic/constants/heavy-rules`), and the program queues itself through `bin/queue-run`.
  Agent commands reach their pane by file (`bin/tmux-run -f`), so no command line carries their words, and run with
  stdin from `/dev/null` (`agentScript` in `agent/tools/agent-terminals.ts`): a program that reads stdin ends at once
  instead of waiting on the pane, and one a person must type into is run with `</dev/tty`. A rule may
  name its memory price (`size`, which `queue-run --size` hands the gate by name), and the editor's typecheck has a lane
  of its own, one at a time at 7 GiB, taken even under a `pnpm -r typecheck` that already holds a heavy slot.
  Supported `cargo run` invocations build under the queue at the `cargo-build` price (7 GiB), then start the original
  run with the build slot released. This prebuild stays local to warm its artifacts; unknown options keep the original invocation.
  `queue-run` records wait intervals in the terminal capture directory; `tmux-run` excludes their union from the
  foreground window and names the queue position and holders if it returns while still queued. The Bash hook gives
  queue waits room under the SDK's ten-minute ceiling and returns at 590 wall seconds; explicit short deadlines stay. Process metrics
  classify Rust tools and native compilers and linkers beneath them as toolchain.
- (2026-11-19) A repository declares its own heavy commands in `.intentic/heavy.json` (`workspace/deps/heavy-classes.ts`
  reads every repository's, under the owner's `heavy-commands.json`): scripts matched by path through wrappers for
  python3, bash, sh, uv and make (`bin/heavy-shims/interpreters`, put on PATH only while a class is declared) or
  commands by their first words, each with a pool, limit, memory price, and `exclusive` or `quiet`. `queue-run
  --exclusive` holds a gate every queued command takes the other side of (a turnstile, then a shared lock it keeps), so
  nothing else heavy runs beside such a command; `bin/quiet` is that lane for timing runs, waiting for calm and
  printing the conditions beside the result. (2026-11-24) While that lane is held or waited for, a local spawn's answer
  says who holds it, how many runs wait for it and how many of those are the parent's own children; a wait's progress
  says it of a child whose own command holds the lane, waits for it (its place in line) or is held at its gate.
  `system/resources/queue/quiet-lane.ts` reads the gate's holder and waiters off /proc when that answer is written, and
  `agent/subagents/quiet-lane-words.ts` words them. Cargo starts through `heavy-launch.cjs`, which picks its jobs and test
  threads from the room it was given. `memory-room` never starts a command below a person's turn's room: it holds it to
  its ceiling and then exits 75. (2026-12-08) Above it, short of its price, one rule decides (`heavy/memory-floor.mjs`
  `shortDecision`, applied by the room socket, which answers `decision`): it holds while waiting helps, that is while
  heavy work the budget admitted is still running (`room-wait-queue.ts` `runningWork`, by pid, kept past its
  reservation), reserved, or the shortage eases, up to its ceiling; it starts short only a command priced by its rule,
  and that start's price is claimed in the ledger; a command measured to take more than is free is not started (exit
  75) and is told to run with fewer jobs or threads, narrower, or elsewhere. (2026-11-22) The room socket prices a
  queued command at least at what the same command (`@intentic/constants` `heavy/command-peaks.mjs`, whose cargo words
  keep an explicit `-j` and `--test-threads`) took at its peak lately, plus 15%, capped at the sandbox's limit:
  `system/resources/queue/peak-watch.ts` measures the process tree queue-run's pid leads from its exec to its exit
  (resident and swapped), and
  `system/resources/queue/command-peaks.ts` keeps each command's last five peaks within two weeks, 300 commands at most,
  in `/history/command-peaks.json`. `memory-room` names the price and the peak behind it on its wait line. (2026-11-25)
  An agent's line that grew heavy WITHOUT the queue (a script, a binary run by path, which no rule or shim names) is
  priced the same way: `system/resources/queue/unqueued-peaks.ts` sums, per tmux-run runner, the memory and swap of the
  processes in its session the queue does not cover (no `INTENTIC_HEAVY_HELD`/`INTENTIC_QUEUE_SLOT`, process-scan.ts
  `queued`), and a run that peaked at 1 GiB or more is kept in the same file under the line's signature
  (`heavy/command-peaks.mjs` `lineSignature`, rule `learned`, which the Bash hook writes beside the run). The next run
  of that line goes behind `queue-run --label learned` (pool `learned`, two at once; background jobs `learned-jobs`,
  four), the gate asked for its peak by `--key`/`--command` so peak-watch measures it again, and one `--note` line says
  why (`system/resources/queue/learned-lines.ts`). Only lines the daemon writes (Claude Code, its judged shells) are
  measured and queued so. `offload-run` says how to keep an offloaded command here (`INTENTIC_OFFLOAD=0`). Agents' guide:
  `seed-skills/intentic/references/heavy-commands.md`.
- One `ResourceBudget` (`workload/resource-budget.ts`) decides whether there is room for more work: the turn door, a
  child waiting for room, heavy commands (over the local `room.sock`) and the editor's memory gauge all read its one
  snapshot, taken by the formula in `@intentic/constants/memory-room`. (2026-11-02) That reading is the sandbox's cgroup
  and the kernel under it, which on a Windows PC is Docker Desktop's WSL2 VM, not Windows: rog's VM read as roomy while
  Windows had 1.1 GB left and froze for 43 s. So the Windows side's machine agent answers the device heartbeat (`ping`,
  every 30 s) with Windows' available and total memory, the hub keeps the last answer, and `hosts/host-memory.ts` adds
  it to each reading when that connected machine is the one running this sandbox (found from device listings already
  held; with none known, one listing is asked for every 15 minutes). Work nobody waits on (the heavy-command queue,
  background children) then also waits while starting it would leave the host under 1.5 GiB or a tenth of its memory,
  whichever is more, and is told so by name ("rog, the machine this sandbox runs on, is low on memory: …"). A person's
  turn is never held for the host. No such machine, a distro whose Windows side is not connected, an agent older than
  the field, or an answer over two minutes old is no host constraint, never "no room". (2026-11-26) Work is charged
  against the host only what the VM would take back from Windows: the smaller of its cost and the VM's free memory that
  free page reporting already handed back (`guestFree.reportableBytes`, below), after work that just started takes its
  share. The VM's page cache and its stranded free memory are charged to Windows already, so work that would take
  nothing is never held: on rog, whose VM keeps its 22 GiB while Windows sits under its line, 698 of 743 heavy commands
  had waited the whole two minutes and then started anyway. Without the guest's figures the whole cost is charged.
  (2026-12-21) The last heartbeat is up to 30 s old, and work held on it was let go on the next one: 74 of the 88 hours
  heavy commands here were held for room in two weeks were held on rog's figure, and on one day 107 of the 169 commands
  admitted after such a hold started within the same six seconds of the half minute. So a verdict that would hold work
  for the host is taken again on a figure asked from the machine then, and while work is held for the host each look
  asks again, at most once in five seconds (`workload/readings/room-readings.ts`, `HOST_HELD_MAX_AGE_MS`); the answer
  stands for every reader until a heartbeat is newer. Work the heartbeat's figure admits is admitted on it as before.
- (2026-11-26) While that host reading is under the same line, the daemon also gives memory back from its own cgroup
  (`hosts/reclaim/host-reclaim.ts`, ticked every 10 s from `bootstrap/boot-schedulers.ts` while one of the owner's
  computers is connected, the only source of that reading: `hosts/connected/while-hosts.ts`) by writing a byte target to
  `memory.reclaim`, with `swappiness=0` (file cache only) while turns run and `swappiness=200` (cold anon into zram too)
  when idle, where the kernel takes the key. Every sandbox on the PC sees the same shortfall, so each takes half of it
  scaled by its own size against half the host's memory, 0.3 of that while turns run, at most 2 GiB, and none while its
  memory pressure is 15% or more. While turns run it also asks for no more than the cgroup's `inactive_file`: past
  the cold list, the kernel takes the cache those turns are reading. A minute later the host reading is logged against the one before:
  a reclaim Windows did not feel doubles the wait before the next, up to ten minutes. `memory.reclaim` answering EAGAIN
  is a partial reclaim; one that cannot be written at all turns this off until the daemon restarts. Measured on rog
  that day, a 1 GiB reclaim took under 1.1 s and freed that much in the VM, in blocks too small for free page reporting
  to hand to Windows, whose available memory did not move beyond its noise: the machine agent's drop stays the
  fallback (its README). That agent now also lowers the VM's `page_reporting_order` while Windows is short and more
  than a gigabyte of the VM's free memory is stranded (on a VM backed by small pages, rog's, it holds it until the
  agent stops), which lets about two fifths of a reclaim reach Windows instead
  of a fifteenth, and the heartbeat's `memory` carries the VM's footprint (`vm`) and its free memory split into
  reportable and stranded (`guestFree`) beside Windows' figures, each with when it was read; the fleet advice reads
  both (next note).
- (2026-11-26) The composer's "this machine is busy: only 1.9 GB of memory free" was Windows' Available less the 3.1 GB
  line the host keeps, while the sandbox had 10.5 GB and the WSL VM held 16.6 GB: it matched nothing the owner could
  find. The fleet advice (`GET /offload/placement`) now carries the computer under this sandbox beside its verdict
  (`here.host`: Windows' own Available, that line, the VM's footprint and unused part where read, the sandbox's own
  free, and which of the two its free memory came to), so the line names what is short in figures Task Manager shows.
  While the computer is what is short the strip offers "Free memory", `POST /system/memory/reclaim` (the owner's): the
  reclaim above, pressed now (`hosts/reclaim/host-reclaim.ts` `press`), answering what Windows had just before and five
  seconds after, so "Windows got nothing back" is an answer it can give.
- (2026-11-29) Two drafts open on rog while it was short of memory disagreed: one said so after a delay, the other said
  nothing. The editor read the fleet advice once per draft (keyed by its provider, harness and conversation, each
  waiting on its own runner refresh), and drew the line only with an offer, which a draft whose model cannot go to a
  runner never has. The advice is now two reads: `GET /offload/fleet`, the machines for a session that could go
  anywhere, which every composer shares, and `GET /offload/fit`, whether one draft may leave at all, which measures
  nothing. `GET /offload/placement` stays, as the two joined (`runners/fleet-advice.ts` `fleetAdvice`).
- (2026-11-25) Every agent turn running here holds a lease on what it is expected to grow into, so how many agents run
  at once across the sandbox is set by what agents here measure, not by a count. `system/resources/agent-envelope.ts`
  learns the envelope from the minute's process scan: each conversation's processes the heavy-command queue does not
  cover, sampled while its turn is live and its runtime runs here; each agent's 90th-percentile minute once it ends; the
  75th percentile of the last 50 (`/history/agent-envelopes.json`; 1 GiB until 8 are measured, kept within 256 MiB to
  4 GiB). An agent turn nobody waits on is priced at the envelope and starts only where every other live agent turn's
  lease (the envelope less what it holds now) and its own still fit beside a person's turn in the sandbox's own room
  (`workload/leases/agent-leases.ts`); its row says so, and the snapshot's `agents` says how many more fit now. Held
  children of different parents take turns for room (`room-wait-queue.ts` `fairOrder`), and an agent turn reads the
  host by its last minute's median rather than its latest reading. A person's turn and heavy commands are judged as
  before, and `SUBAGENTS_AT_ONCE` (20, `agent/subagents/starting/limits.ts`) stays a per-conversation limit.
- Stored files evolve under one engine (`store/`). Each is declared with `defineDocument` beside its store, carrying
  the conversions its shape has had, its path and its layout. A document on `/history` also says whether it travels in
  a bundle (`portability`, and the `note` the bundle report shows when it does not); a workspace or auth one is found by
  its path in the contract's state-file tables (`stateFile`). The bundle's `/history` table
  (`store/evolution/history-state.ts`) is those declarations plus a short list of the paths no document claims (git
  dirs, the database, logs, keys the image writes). (2026-10-20) Before, the documents were listed there too, by hand,
  in the contract, and a document added without its line broke CI twice; a store opens it with `store/open-document.ts` (`openDocument`, `openEntries`, `openIdList`,
  `openDirectory`), which parses with the document's own schema through the contract's one `readDocument`, runs its
  conversions on every read and keeps what this build does not know on writes, so a store's next save is what
  persists a converted shape. A handle holds what its file last read as, frozen, and answers from it while the file's
  stat identity provably has not moved (`store/memo/file-memo.ts`: racy timestamps re-read the bytes and compare); its own
  writes refill it, and every read still records its manifest problems. (2026-11-24) Before, every read re-read,
  converted and validated an unchanged file; cloning per read was rejected because passthrough pairs a write's
  entries with the read's by reference. (2026-12-21) A write to a document the workspace's git tracks is announced by the
  store (`store/evolution/document-writes.ts`), and one listener commits it (`seams/config-commits/config-write-commits.ts`)
  whoever wrote it, a page, an agent's tool or a timer: a request's writes as one commit before it is answered, any other
  on its own. A file that already held uncommitted edits is left to whoever made them, and a runner commits none, since
  its syncs put its own back over the parent's. Families of files with one shape (the doors' enrollment and burn files, the two vaults,
  the two install ledgers) are one spec factory each. A runtime's regrowable cache is the only file opened without a
  document (`cacheFile`); `store/documents-coverage.test.ts` fails on any other. Before any store opens, `store/evolution/state-convergence.ts` does only what a read
  cannot (documents that moved, structural steps: a regroup, a database schema, an import) under a journal a
  rolled-back build undoes, committed once boot converges; it runs each document's conversions without writing, so one
  that would fail is named first, and each stored file whose conversion fails is put on the owner's problems card
  (`manifestProblems`, as a standing problem like the conversation database's) until the next start (2026-12-17). A step or write that throws partway is put back at once, `/health` reports the
  journal `failed` for the rest of that boot (a host takes it as the update not having taken), and the stores go on
  converting on read; nothing of that boot commits. `src/state-plan.ts` is the same plan, read-only, for `ic`'s pre-flight, and `src/environment/compose-overlay.ts` prints, read-only, the environment overlay this image's daemon composes for a sandbox, which `ic` builds on a swap onto it (`composedOverlay`, the same function the daemon materializes). Both
  take every document and structural step from `bootstrap/state-registry.ts` (`main.ts` hands it to the boot step),
  never from what a process loaded; it sits in the boot wiring, above every subsystem, because it imports them all.
  `scripts/write-indexes.mjs` (`pnpm indexes`, run before this package's typecheck, test, dev and build, and by the
  fixers in the tree a land writes into: `conversations/land/rederive.ts`) writes it from every
  `export const name = defineDocument(…)` (or `defineStep`) in the source, failing on a definition in any other form,
  and writes `store/evolution/history-documents.generated.ts` from what each `/history` document declares, failing on
  one that does not say whether it travels, as literals.
  `store/shapes/write-state-shapes.ts --freeze` (which the fixers run next, when the change reached a daemon or
  contract source) reads it and records each document's shape in `store/generated/state-shapes.json` by the release
  that first shipped it, and in `store/generated/state-defaults.json` what each top-level key reads as in a file that
  never wrote it (`store/shapes/default-releases.ts`): `store/released-defaults.test.ts` fails on a default that moved
  from its newest released value with no `pinDefault` keeping the old one, except in a document of choices (`sparse`,
  settings.json): its file holds only what differs from the defaults, so what it leaves out nobody chose, and a new
  default is meant to reach it. The freeze first asks `scripts/state-freeze-fresh.mjs`, which loads no daemon
  module, whether any file the last certified freeze read has moved (`store/shapes/freeze-closure.ts`), and is skipped
  when none has. These writers run in the background after landing. A commit waits for them, so generated outputs join
  the source changes in it. Staging by a chip or by the file does not: it writes the index and the writers write files, so
  the two hold the repository's lock side by side (`store/git/repo-lock.ts`), and what the writers move
  after a chip took it is staged again before a commit may start (`afterDeriving` in `conversations/land/rederive.ts`).
  While they run or wait, `GET /git/changes` names the repository in `deriving`, and their start and end go out on the
  `landings` push, so the Changes panel says what a Commit is waiting on, and the read after the end lists what
  they wrote (`git/review/coalesced-scan.ts`). Attribution caches source claims only and reads generated paths afresh, including release-stamp updates with the
  latest landed work. Explicit file selections and existing unrelated staging keep their normal Git behavior.
  `--checks` (this package's `pretypecheck`) derives the uncommitted `state-shapes.ts` from it: every released shape
  must still fit today's schema after its conversions and lose no key without a `drop` or `rename`
  (`store/evolution/conversion-types.ts`). The replay takes a run of drops at one place as one step: a carried
  history (a bundle's definition's settings table) is replayed at depth, and one step per retired key had put a
  bundle's shapes at the edge of the compiler's instantiation depth (2026-12-02).
- **State support has its own floor.** `store/evolution/state-floor.ts` names the oldest release whose files this
  daemon still promises to convert. It starts at `1.188.0`, the oldest release represented by the frozen state
  records. The generated type checks use that floor as every document's baseline (a document can keep a later,
  narrower horizon of its own). Before raising it, run
  `node _tools/checks/state-floor.mjs --floor=<next-release>` from the repository root. It fails with the exact frozen
  forms to remove and every `compat(state<x.y.z)` conversion, structural step or importer branch the new floor retires;
  the ordinary check reruns against the constant. A state tag belongs beside the branch it retires, just like a daemon
  compat tag. This turns a floor raise into a deletion list instead of leaving old conversion code behind forever.
  The floor does **not** currently refuse an old sandbox at boot: `.intentic/local/newest-run.json` says only which
  daemon last finished booting, and document conversions intentionally happen on read and persist only on a later
  write. A sandbox can therefore have a recent boot stamp while still holding untouched bytes from a much older
  release; a journal and conversion ledger describe work this daemon did, not the release that wrote every file. A
  safe runtime refusal needs a durable per-document (or transaction-wide) writer-release stamp, written atomically
  with every state write and carried through moves/imports. Until that exists, treating `newest-run.json` as proof
  would reject good data or, worse, silently accept old data.
- A rollback is decided by release: `.intentic/local/newest-run.json` names the newest version that booted all the way
  here (a build stamps it when it commits, never before), and a build older than it reports a downgrade and keeps its
  hands off what it cannot read. A build whose boot failed leaves no stamp, so the version a host puts back is no
  downgrade. The digest of a build's
  conversions (every conversion's description, earlier address and step id) identifies its journal episode: only a
  build with the same digest resumes one, and any other open episode is put back. The conversion count earlier builds
  compared is still written for them, and decides nothing.
- A `rename` conversion moves a key and nothing more: there is no grace window writing both names. A build rolled back
  past a committed rename keeps the new name as a key it does not know, and reads its own default for the old one.
- A boot that fails before the readiness gate writes why to `/history/boot-failure.json` (`system/boot/boot-failure.ts`:
  when, this build's version, the error with the first lines of its stack, the step) and exits 1, so netd starts
  it again with backoff instead of a daemon that answers `/health` and never serves; `ic` reads the file, and the next
  boot that reaches the gate removes it. `INTENTIC_FAULT` is the nightly update drill's hook for exercising that and the
  host's rollback (`system/boot/fault.ts`): `crash-at-boot` fails the boot before convergence, `crash-after-ready` exits 1
  twenty seconds after the gate opens, `fail-conversion` makes convergence throw with an episode open. Production images
  never set it; any other value is ignored.
- A sandbox takes a downloaded update by itself (`system/updates/auto-update.ts`, started by
  `bootstrap/update-when-quiet.ts`), but only where a machine's `ic` swaps its container and only an update that machine
  already staged, so what it decides is the half-minute restart, never a download. A hosted sandbox does the same
  through the platform (2026-12-19): the newest release is its staged one, and the restart is asked of the platform's
  `hostedSelfChange` ingress route under the sandbox's connect token (`system/updates/hosted-self-change.ts`), which
  restarts the machine onto the new image or, with an approved environment, rebuilds that on the new base first. It
  holds that restart while an agent is mid-turn or landing, a subagent or workflow runs, somebody has the editor on
  screen and in use (presence's `away`), a terminal printed in the last ten minutes (for the first day of waiting),
  something scheduled is due within ten minutes, the owner paused it, the release has breaking notes (those always wait
  for a person), or the guardrails' `sandbox.restart` asks (Secure: the `guardrails` hold, lifted only by the owner's
  press). It never takes a version the machine already tried and went back from (`/history/update-outcome.json` says
  restored or rolled back): the staged marker outlives a swap that is undone, and taking it again would loop. Then it
  counts down where any connected page can stop it, and hands the machine the same `update` the button sends, asking the
  next boot to resume what the restart cuts. The owner's switch and pause live in `/history/update-policy.json`;
  `/info`'s `autoUpdate` says where it stands, and the `update` runtime domain tells every page when that moves.
- Whether the sandbox is busy is one answer asked for a purpose (`bootstrap/working-now.ts`, 2026-10-05). A restart (the
  automatic update, a device rebuild asked to wait, the host's keeper reading `/run/intentic/work.json`'s `liveTurns`)
  waits for turns, lands, running subagents, workflow steps and the work an extension holds in flight (`api.work.hold`,
  `extensions/runtime/extension-holds.ts`, for as long as its request stays open); idle-stop waits for those and for
  parked subagents and armed watches, which only this daemon's clock moves on. The device rebuild used to wait for turns
  alone.
- Sleep keeps every promised clock in `bootstrap/promised-wakes.ts`: cron and one-time automations, scheduled
  messages, held countdowns and approved actions. On a hosted machine (`system/sleep/idle-stop.ts`):
  - A promise due within seven minutes (the platform's two-minute lead and five minutes asleep) keeps it awake. Before a
    later one can sleep, `system/sleep/hosted-sleep.ts` obtains the platform's durable alarm acknowledgement; with
    nothing due it sleeps whatever the platform answers.
  - The watchdog rechecks clocks, work and terminal activity after that write, retracting the alarm if sleep is refused.
  - It starts with the platform presence, before the boot chain, so a stalled boot still stops. The alarm the last
    sleep left stands until the schedulers and resumers have started, when the boot retracts it.
  - A boot that alarm made (the daemon's own marker on the history volume) sleeps after five quiet minutes rather than
    the whole window, once its turns, subagents, workflows and watches have ended. A person connecting, or a command a
    turn left running for them, gives it the whole window.
  - Webhook and listener automations do not hold it awake: an always-on receiver would spend its month's hours in days.
    Instead every sleep saves its wake doors with the alarm, the one with nothing due included (2026-11-27,
    `system/sleep/wake-doors.ts`): each enabled webhook automation's fire URL whose token was handed out, and each
    extension public route declaring `wakes: true` while an automation listens on that extension's provider. Only the
    SHA-256 of each door's secret leaves the machine (the fire token, or the route's wake secret, kept in
    `.intentic/secrets/doors.json` under `wake`). The boot's retraction clears them. A request at a door while the
    machine sleeps is answered 503 with `Retry-After` by the edge while the platform starts it, so a sender that
    retries (Slack, Telegram) is heard; one that never retries (GitHub, unless somebody presses Redeliver) still loses
    what it sent while the machine slept.
  - A boot a request at a door made (the platform says so in its answer to the boot's retraction) is graced like the
    alarm's: five quiet minutes, so a stray wake costs a boot and those minutes.
  - Its last word before the stop notes the sleep on the history volume and tells every extension watching
    (`api.sleep.beforeSleep`, `extensions/runtime/extension-sleep.ts`) at once, waiting up to ten seconds for them to
    answer ready; once asked, the stop is never called off. `api.sleep.boot()` answers whether the last stop was such a
    sleep and whether a request at a door started this boot.
  - Beside those hooks it hands the platform the one credential that may leave the sandbox (2026-11-27,
    `system/sleep/sleep-watches.ts`): the bot token of each connection whose card declares `sleepWatch` (Discord's)
    and whose owner turned its consent switch on, while an automation listens on that card's provider, on a hosted
    machine only. The platform holds the bot's gateway connection while the machine sleeps, notes where each message
    for it is, wakes it, and deletes the token at the daemon's first word. The card's extension asks once what was heard
    (`api.sleep.heard()`, `POST /extension/sleep/heard`, `extensions/runtime/sleep-watch-cards.ts`), only for its own cards.

  Fleet initialization restores queued conversations before clocks are read, so a persisted booking is visible before
  any browser opens its chat. Locally, `ic` asks `/run/intentic/sleep.sock` for a fresh reading immediately before
  stopping, and a failed answer keeps the sandbox awake. Enabled, unexpired webhook and listener automations keep a
  local sandbox awake, where staying up costs only memory. (2026-10-18: sleeping through a distant booking or cron and
  catching up at the next visit was rejected; each promise needs an alarm outside the sleeping process. The minute
  heartbeat alone could miss a newly saved booking. Refreshing the heartbeat on every roster and workspace change was
  rejected: up to ten full readings a second during a turn, for an answer the socket already gives fresh.)
- `conversations.db` never keeps the daemon down (`store/conversations-db-recovery.ts`): after a run that died
  unannounced it is quick-checked before anything reads it, and a file that fails to open or to pass is moved aside with
  its sidecars as `conversations.db.corrupt-<ms>` (never deleted), what still reads of it is copied into a new file with
  `VACUUM INTO`, or an empty one is made, and the owner's settings-problems card names the whole file. One missing while
  conversation directories remain is made again empty the same way. A file the check calls sound but this build cannot
  bring to its schema is the build's fault, not the file's: it is left where it is and the boot fails, so the host puts
  an update on probation back.
- The boot's orphan sweep (`store/conversation-units.ts`) moves a conversation directory no database row owns to
  `/history/trash/conversations/` rather than deleting it, and removes it 14 days later; the blob sweep counts the
  records there as names still standing. It moves nothing on a boot whose database was made again, or while the
  database holds no conversation but directories remain: a lost database is not a fleet of orphans.
- What a daemon run leaves behind is somebody's to end (2026-10-05). Every process the daemon starts carries its run's
  generation (`INTENTIC_DAEMON_GEN`), and its detached children say what they are (`INTENTIC_DETACHED`: an isolation
  anchor, the sign-in Chromium, the extension backend host, and every command run to a deadline; `seams/workload-stamp.ts`). The boot ends a
  stamped process of an older run outside tmux unless it is meant to survive (X displays, openbox, VPN and exit
  clients, dockerd, model servers; `system/boot/generation-sweep.ts`), and the reaper ends a command past its deadline
  on a pass armed for that instant. The reaper passes when something becomes reapable (a run beginning or settling,
  tmux saying a session, pane or client changed, `terminal/tmux-watch.ts`) and keeps a minute's clock only while it
  holds something; a sandbox holding nothing costs it no wakeup (2026-12-07). A command the daemon waits on (an automation's guard, a loop's stop check, an extension's `api.exec`, a
  watch check, an edit rule, a turn's JS run, a Python check) runs through `workload/run-check.ts`: its own process
  group, ended whole (SIGTERM, then SIGKILL) at its deadline or an abort, in a workload class, its output capped; `process-tiers` in
  `_tools/checks` ratchets the hand-rolled rest. Pi turns are stamped with their conversation, a `one-shot` helper is live while its
  parent is, a forced reap's SIGKILL follows even after a discard forgot the conversation, an armed watch no longer
  shields a finished turn's processes, and a tmux session an agent made by hand goes with its conversation
  (`system/boot/reaper.ts`). `opencode serve` stops after 30 idle minutes, and with the Cursor runtimes on shutdown.
- A conversation's managed dev preview (its demo server, `preview demo`; 2026-10-27) is started by the demo's dev
  script from the turn's own shell, so it runs in the turn's mount namespace and serves that conversation's tree, and
  leaves a record in `/tmp/intentic-previews` (`@intentic/constants/dev-previews`). The reaper is handed each live
  record's pid as if it were a pane's (`processes/dev-previews.ts`), so the server outlives the turn; the same keeper
  stops one its own idle stop missed and holds the cap of three. A server in an agent domain lives in the domain's pid
  namespace and still ends with its turn. The daemon does not start previews itself: between turns it has no way into
  a conversation's namespace.
- Idle resource policy (2026-10-25): listed workspace previews rest after fifteen minutes without a visit or an open
  connection (to the assigned port, or, for a dev server that binds its own, to what its preview resolves it to:
  `appInUse`, 2026-12-17), even while editors and agents remain active, and their preview route wakes them with their autostart
  recipe. Unknown socket state preserves the server. Arbitrary shell jobs have no safe replay recipe and retain
  their existing lifetime. An agent's browser is ended after ten idle minutes, shortened to two while the
  shared memory budget reports sustained pressure; visible streams, in-flight browser tools, help requests and the
  person's own window are protected. Paused or closed streams release their hold. (2026-12-21) Ended means its process:
  until then the clean-up, and the editor's Close, only dropped the daemon's connection, and Chromium stayed up, unseen,
  until the turn's end. The browser a conversation turned from to another account goes by the same clock. The agent's
  next call opens a new one and says why. Child tools use four libuv workers by default; the daemon retains its own pool
  and explicit child environment settings still win.
  (2026-10-26) Explicitly restricted child environments keep their boundary; adding daemon variables to them was
  rejected. Browser calls hold their sessions until completion or failure; Codex stream teardown and aborted Claude
  hooks also release their holds, so an interrupted tool does not retain a browser indefinitely.
- The Workspace's Git routes accept an optional `view` naming a branch or session worktree. Scans and mutations
  resolve that checkout, including its own index, runs and push state. Paths outside the selected composition refuse;
  shared `/work` stays on its main line. Branch checkout refresh and idle cleanup preserve uncommitted work.
  Destructive Git actions checkpoint the selected checkout separately from shared workspace history.
- A conversation started from a branch defaults to that repository's folder. Its landing refuses changes in any
  repository without a branch destination before writing anything; those changes stay in its worktree. Work lands
  uncommitted in the branch checkout, where the owner stages and commits it through Changes.
- Review Git evidence is reused for matching checkout generations and placement/landing metadata, for at most ten
  seconds and a bounded set of conversations. Ignored outputs and files outside checkouts are read fresh.
  Missing change-feed coverage falls back to fresh readings. Landing expiry retains only the paths a landing can
  claim, with repository-wide head touches shared once; a path touched and then reverted stays expired.
- A job an agent kept running for the person survives a restart and never expires (`agent/tools/jobs/background-jobs.ts`
  `keptJobSessions`, adopted by the boot's session sweep), and archiving, purging or discarding a conversation cancels
  the subagents it spawned (`agent/subagents/family/family-cancel.ts`, carried out by `family/child-cancel.ts`, which
  also runs an agent's cancel down the subtree and halts what it stops, `conversations/actor/conversation-halt.ts`); a paused child is
  kept as paused on its own file (`agent/subagents/spawned-children.ts`), so a restart still tells its parent how it ended.
- Spawned children keep their checkout warm for 20 minutes after a completed, failed or killed turn, then the periodic
  sweep commits any remainder onto `agent/<child>` and parks that branch. A quick follow-up `send` restores it through
  `ensure`; a held child remains reviewable, mergeable and landable from the branch refs. The sweep skips running or
  queued turns, pending questions, background jobs, active land leases and work whose standing is still ready. While
  disk is short, the pressure watch retires eligible child checkouts immediately, oldest idle first. An automated child
  start refused by checkout space remains pending in a FIFO line and retries composition every 30 seconds for up to six
  hours; cancellation removes it immediately. That same composition path runs when a workflow worker resumes after a
  restart. (2026-11-22) On marta, a fan-out left 81 finished worktrees of a 3.7 GB workspace checked out, filling the
  engine disk; the restart resumed the workflow and began making more. The previous policy had no finished-child
  retirement or disk admission wait. A child may pass `paths` to keep only those workspace folders and each repository's
  root-level files; excluded repositories and folders are never checked out, and admission prices the same sparse cone.
  The first significant local spawn also reports its per-child cost, disk room above the floor and largest folders; a
  workflow keeps that warning once in its run log.
- Git survives a host crash (2026-11-03). On 10-30 rog lost power under WSL2 and came back with 45 loose objects and
  `refs/stash` in `/history/gits/root` all NUL at their right size, and 22 files of one checkout the same; the next
  checkpoint committed the zeroed files and a land died 15 hours later on `inflate: data stream error`. Now every
  git the daemon starts, and every managed repo's own config (`repo-git-dirs.ts`, `root-repo.ts`), sets
  `core.fsync=all` with `core.fsyncMethod=batch` (`@intentic/base/git` `durability.ts`), so a write git reports done is
  on disk. After a boot whose previous run was `killed` or `unknown`, and whenever a git fails on damaged storage,
  `git/integrity/crash-check.ts` reads every repository through in the background (ten-minute budget): loose objects
  are inflated and hashed against their names and the bad ones moved to `<git dir>/intentic-quarantine/<time>/`,
  zeroed refs go back to their reflog's last sha, `fsck --connectivity-only` names what is missing, and each missing
  blob is written again from any checkout file that still hashes to it (each missing tree from an index that still
  describes it, `write-tree`). What is still lost is one row per repository on the settings-problems card, filed on
  `/history/gits`. A checkpoint leaves a tracked text file that became all NUL at HEAD's size, or empty, out of its
  commit and tells the conversation (`git/integrity/zeroed-files.ts`), and a land that fails on corruption is kept
  with code `repo_corrupt`, which the board words and offers to land again. Only the plain `fsck` was rejected: it
  passes a zeroed blob (it only checks that the file exists), which is why the bytes are read.
- A restart storm resumes nothing (2026-10-05): each boot is recorded in `/history/boot-history.json`
  (`system/boot/restarts/boot-history.ts`), and the third within 30 minutes honours neither a resume ask (which `ic` now writes
  before every restart) nor autoResumeOnRestart, says so in the log and on the settings-problems card, and leaves the
  cut turns interrupted. A parked turn whose cards cannot come back is given up after three boots.
- One restart policy for everything a restart cuts (2026-10-12). The boot works out once whether anything comes back
  (`agent/run/turn/restart-resume-policy.ts`: the owner's ask, autoResumeOnRestart, a restart storm) and hands the same
  answer to the turns, the automation fires and the loops and workflow runs. A loop or workflow run used to restart on
  every boot regardless; when the policy says no, it is now settled `stopped` with a detail saying the sandbox restarted
  while it ran. An automation fire's journal row also keeps the sender's lane, thread and provider session, so a
  restart's re-fire runs on the role the sender was given and settles the same thread.
- Every automation fire runs inside the automation's own `allowedTools`, whichever door it came through (2026-10-12):
  `runFire` reads it off the record, so schedules, webhooks, channel listeners, approved holds and restart re-fires
  are bound the same as the visitor-chat and issues extensions' listeners. The list is a boundary, not a permission hint: on the Claude
  Code loop a PreToolUse hook refuses every call off it (`agent/tools/tool-allowlist.ts`), on Codex its per-thread
  PreToolUse hook does the same through the door's policy gate (`runtimes/codex/codex-hooks.ts`), and a runtime with no
  check before every call (`toolAllowlist: false`: OpenCode, Cursor, ACP agents, Pi) never runs a turn that carries
  one. The model ladder passes such rungs over, and with none left the run is recorded as refused, saying why. Channel listeners hold the same two ceilings as the other
  doors (`automations/door-admission.ts`: messages a minute per sender, wakes a day per automation), and every door
  caps its body while reading it (`http/bounded-body.ts`), so a chunked body with no length is still refused at the
  limit. Rejecting a held wake withdraws its approval push, records a skipped run and tells the channel or visitor it
  came from (`automations/held-wake-answers.ts`).
- A channel's thread is a conversation (2026-10-13). A listener message that names a thread (a Discord thread, a Slack
  thread) is keyed by it, kept a week of quiet rather than a channel's two hours, and its origin carries the thread so
  what is said between turns goes back into it (`automations/listeners.ts`). A message for a thread whose turn is
  running goes into that turn between tool calls when the runtime takes words and the sender needs nobody's release;
  otherwise it fires once the turn ends. A streamed dispatch tells the channel which conversation answers (with its
  link), each step and the checklist (`extensions/listener/listener-progress.ts`), and why nothing runs yet (held for the owner,
  queued behind another turn of the automation); a subagent's narration no longer reaches the channel. A person in the
  channel may stop the turn through `POST /listeners/<provider>/stop` when the automation's sender rules answer them
  unreleased (`stopChannelTurn` in `automations/listeners.ts`), and an approved hold's answer is posted where it was asked.
  Threads of one automation are worked on side by side (2026-10-13), up to `THREADS_AT_ONCE` (3, `automations/fire/automation-fire.ts`); one more waits, and its channel is told it is queued (`FireLanes` in `automations/scheduler.ts`). A fire
  on one thread still waits for the one running there, and a fire no provider thread owns (a schedule, a webhook, a
  channel-level message) still runs alone, waiting for every fire of its automation and holding up every one after it.
  The fire journal holds a fire per conversation (`fire_journal_by_conversation`), so a restart re-fires each thread
  that was in flight on its own conversation.
- A role's folder fence and its `sandbox` power are judged by path segment, by the contract's `fenceAllows` and
  `isSandboxPath`, and see every editing tool `rules/edit-tools.ts` lists (`roles/role-scope.ts`, 2026-10-12). The hash-anchored edit
  tools that the `hashlineEdits` setting once swapped in were removed with it (2026-12-19).
  `/run/intentic/work.json` adds `bootedAt`, `previousBootAt`, `bootsInWindow`, `restartStorm` and `lastRestartAt`
  beside `liveTurns` and `at`, so the host's keeper sees the storm too.
- Every restart says why (2026-10-11). Whoever is about to stop or restart the sandbox (the owner's Devices card,
  update-when-quiet, a rebuild, idle-stop, `ic`, the device keeper, the desktop app) first writes
  `/history/logs/restart-intent.json` (`{at, by, host?, side?, action, reason, checks?}`, `system/boot/restarts/restart-record.ts`).
  The stop logs its signal, that initiator, uptime and build, and stamps them on `daemon-exit.json`. The next boot logs
  one `daemon <build> starting; previous run ended: …` line (stopped, exited, crashed, killed or unknown, whether the
  container restarted and whether `/tmp` was emptied), appends it to `/history/logs/restarts.jsonl` (newest 500) and
  spends the intent. `/health` carries `build` (version, source commit from `build-info.json` or `INTENTIC_COMMIT`, and
  build time; `system/boot/build-info.ts`).
  (2026-11-05) After an unclean stop the boot also draws a post-mortem from what netd and the kernel left on file
  (`system/boot/restarts/post-mortem.ts`): the cause (`memory`, `oom-victim`, `netd-stuck` or `unknown`), what was
  killed and whose, and one sentence, filed on the restart record, whose ending `killed` becomes `netd-stuck` or
  `oom-victim` where the records name the hand. The resume pass reads it: the turns a restart memory caused cut come
  back by `memoryKillPolicy` instead of autoResumeOnRestart.
  (2026-11-03) A run killed without warning is explained by its host where the host can say: the Windows side's machine
  agent answers each device heartbeat with the GPU resets and crashes Windows logged in the last day (LiveKernelEvent
  141/117/116, Display 4101, a bugcheck, Kernel-Power 41; `DevicePingSchema.crashes`), `hosts/gpu/host-crashes.ts` keeps
  each one from the computer running this sandbox once in `/history/logs/host-crashes.jsonl` (newest 200), and the
  diagnostics `restarts` tool says "was killed when the computer it runs on went down after a GPU reset: Windows
  reported …" for a run whose life holds one (from its start to 15 minutes after the next boot).
- The host GPU is used on request (2026-11-03). With the GPU switch on, a sandbox on a Windows PC has the owner's display
  GPU through WSL (`/dev/dxg`, the driver's libraries in `/usr/lib/wsl/lib`). The engine used to put those libraries on
  the whole container's `LD_LIBRARY_PATH`, so the daemon, every agent shell and every browser rendered on that GPU
  unasked (65 conversations on rog); on 2026-11-02 a browser started with `--ignore-gpu-blocklist` hung it
  (LiveKernelEvent 0x141) and powered the PC off. Now the engine's CDI spec only names where the libraries are
  (`INTENTIC_GPU_LIBRARY_PATH`), the entrypoint and `bootstrap/daemon-env.ts` take them off any path an older engine
  still sets, and a command gets the GPU through `gpu-run <command…>` (`bin/gpu-run`): the same device and libraries,
  unthrottled, with no wall limit unless `--timeout` sets one. Settings `gpu.shells:
  "all"` gives it to every agent command instead (`gpu-run --if-available` in front of each line the terminal panel
  runs, `agent/tools/agent-terminals.ts`, whichever loop sent it), so on WSL each carries the driver's libraries on its
  `LD_LIBRARY_PATH` while the owner's own terminal does not; a turn there is told so, and `gpu-run --cpu -- <command>`
  runs one command off the GPU again (2026-12-08: shinobi-society's agents, under "all", typed `env -u
  LD_LIBRARY_PATH` before the tests that must render on the CPU). The first fresh GPU reset the host reports while something in
  this sandbox had the GPU pauses GPU work (`/history/gpu-pause.json`, `hosts/gpu/gpu-pause.ts`, which the settings read answers as
  `gpu.pausedFor`): gpu-run refuses with
  the event's words and what had the GPU, the Overview's Host GPU row and the attention list say so, and only the
  owner's resume clears it. (2026-12-21) Who had it is `hosts/gpu/gpu-use.ts`'s record: every 15 s it looks for a process
  here holding a GPU device node open (`/dev/dxg`, `/dev/nvidia*`) and for a `gpu-run --on <device>` run in flight
  (marked `INTENTIC_GPU_RUN_ON`), keeping a day of spans in `/history/logs/gpu-use.json`; a span still open at the next
  boot is a sandbox that went down holding the GPU, which answers a bugcheck Windows logs only after it. Before, every
  sandbox on a computer paused on any of its resets, and rog's that day came while the laptop slept with nothing of a
  sandbox's on the GPU, so the owner resumed each sandbox in turn; a reset nothing here had the GPU for is now kept and
  logged only, and a pause from before, in a sandbox with no GPU of its own, is lifted at boot. gpu-run reads what it needs from
  `/run/intentic/gpu-state` (`hosts/gpu/gpu-state.ts`, rewritten on every settings write), and refuses browser flags
  that override the GPU safety list. A turn on such a sandbox is told all of this (`agent/prompt/guidance/host-gpu.ts`).
  (2026-11-19) Every other process renders on the CPU by name: the entrypoint exports `gpu-run --software-env`
  (`LIBGL_ALWAYS_SOFTWARE=1`, `GALLIUM_DRIVER=llvmpipe`, and `VK_DRIVER_FILES`/`VK_ICD_FILENAMES` on lavapipe where the
  image has it), leaving out any the image already sets. gpu-run takes back the ones the sandbox set, while each still
  holds the sandbox's value, for the command it runs, and `gpu-run --status` says what renders where. (shinobi-society
  wrapped 316 commands in its own soft.sh to do the same.)
- A turn parked on a person comes back after a restart as the same run (2026-10-06): while a card is up, the turn
  journal's `run` column holds the run's id and the rows it has drawn (`store/journals/turn-journal.ts`), and the boot
  carries that run on with its own id, start time and rows, raising each card again on the row it already had
  (`turn-resume.ts` `carriedRun`). Before this, the boot started a new run that sent the prompt again. A window still
  showing the old run drew the prompt and the card a second time, so the question could be answered twice, and the
  record lost the work done before the question. The answer's own turn gets a new message id. A card nothing will
  raise again is recorded as cancelled, never left pending.
- Housekeeping runs on one clock that remembers across restarts (`system/chore-clock.ts`, `/history/chore-clock.json`,
  wired in `bootstrap/boot-chores.ts`; 2026-10-05): git maintenance hourly (a repository nothing has written to since
  its last finished pass, by its refs, HEAD and object folders, is skipped without a git, against the stamp
  `intentic-maintained` that pass left in its git dir, 2026-12-07; a stale `maintenance.lock` is now named
  and cleared instead of skipping silently; since 2026-10-21 it first undoes a shallow cut, such as one an agent's
  `git fetch --depth` writes into a full clone, whenever every object behind the cut is still on disk, under git's own
  `shallow.lock`, and leaves a cut with missing history alone, `git/ops/shallow-repair.ts`; the daily gc does the same
  before it prunes), stale git locks and temp packs at boot and hourly with no git running,
  `gc --prune=2.weeks.ago` daily while idle, parked `refs/agent/*` of conversations archived over 90 days ago daily, with their
  `refs/intentic/carried` and `refs/intentic/dropped` markers (`conversations/land/parked-ref-retention.ts`), `/history/trash` past 14 days hourly, checkouts and overlays no
  conversation owns daily (`conversations/worktrees/orphan-checkouts.ts`), every pnpm store the Storage card lists daily,
  never while pnpm runs (`system/resources/storage/package-stores-chore.ts`), full clones on the reference shelf made
  blobless in place daily (`system/resources/storage/reference-shelf/reference-clones.ts`), the agents' dockerd's stopped
  containers, dangling images and build cache past 5 GB daily when it already runs (`capabilities/handlers/docker-prune.ts`),
  and the Nix store down to the profile's current generation daily (`environment/nix/nix-clean-chore.ts`, below).
- The volumes are measured once a week without anyone asking (`system/resources/storage/weekly-scan/storage-scan-chore.ts`,
  2026-12-22), one folder at a time with a pause after each, so the disk-pressure warning and the Storage card name what
  holds the disk this week. A scan a person starts takes its place at once and moves the next one a week on.
- Held conversations (`ready`, `error`, `interrupted`, `conflict`) release their checkout and overlay after
  `heldCheckoutDays` quiet days (7 by default, zero disables), on the hourly archive pass. Work is committed first;
  the branch and board card stay, review and land read the refs, and the next turn restores the checkout. Watches,
  running turns, queued messages and unsent drafts prevent reclaim.
- At most 25 checkouts stand at once (`CHECKOUT_CAP`, `conversations/registry/quiet-checkouts/quiet-checkouts.ts`, 2026-12-22; this repository's own
  sandbox stood at 106). Past that the same hourly pass takes back those idle longest, by the same rules and ten at a
  time, before their `heldCheckoutDays` are up; a zero there turns this off too. Only a conversation quiet for six hours gives its checkout up, so more than 25
  busy ones all keep theirs.
- A new checkout shares its files' blocks with the main one where the filesystem can (XFS, Btrfs;
  `conversations/worktrees/lifecycle/shared-checkout.ts`, 2026-12-22): each file both indexes name the same blob for is
  cloned, then git hashes them all and writes what is missing or differs. One of this repository (18,000 files) took 15 MB
  instead of 256 on XFS, in 3.5 s against 1.5. On ext4 it is the same `git worktree add` as before.
- A runner gives its disk back once its parent stops using it (`runners/reclaim/runner-reclaim.ts`, 2026-12-06: omen's
  two runners held 77 and 41.5 GB on their history volumes and 53 GB in one engine, on a C: drive that ran out). After
  `RUNNER_RECLAIM_HOURS` (24; the parent's, pushed to its runners) with no offloaded
  line, no turn and no conversation moving there, the hourly `runner-reclaim` chore drops every offload tree but each
  repo's most recently used one (`runners/offload/offload-trees.ts`, never a leased tree), retires the checkout of every
  settled conversation whose work the parent already holds (`runner-sync.ts` `workHandedBack`: clean, and its tip
  inside `refs/runner-delivered/<id>` or the parent's main line), trims the sccache to its 2 GB most recently used
  while no sccache server runs, removes artifacts and browser captures older than the window, named ones included (each
  turn's went home as it ended), compresses Claude sessions untouched for the window, and prunes its engine of every image, volume and
  build cache no container uses, buildx builders' caches included. After three windows it keeps no tree and no sccache.
  Nothing used within the window goes, and on a sandbox that is no runner the chore never runs. The same reclaim has a
  second trigger, its host (below): a runner its host names `rejected` gives back within a minute, without waiting for the
  window, everything the long idle stage gives back (every tree no line holds, every settled checkout whose work the
  parent holds, the whole sccache while no server runs), and the steps that cannot tell what a running turn needs
  (leftover files, sessions, the engine) once nothing runs; again every ten minutes while the host still names it. It
  also runs what the disk-pressure watch would have freed on the drive's behalf and the reclaim has no step for (the
  watch's own reliefs, each taking all it may: settled checkouts' build output through the build-output reaper, the main
  checkout's Cargo incremental caches, unused bases), since on such a runner the watch no longer watches that drive.
- A computer that lends itself as a runner keeps a reserve of its drive for its owner and CI, one setting per machine
  (2026-12-08, `@intentic/sandbox-contract/schemas/host-reserve`: omen's 952 GB C: held the owner's CI and two runners of
  191 and 103 GB, and runners grew without a budget until the CI keeper stopped CI). The machine agent writes
  `reserve.json` every minute into the folder ic binds at `/run/intentic/host`: what runners there may still add
  (`roomBytes`) and which of them it wants disk back from. One place says which rule a disk is judged by
  (`system/resources/storage/disk-room/disk-room.ts`): a runner (runner mode sets its slug, `HOST_SANDBOX_SLUG` or
  `runner-<id>`) under a fresh reserve admits a job only where its expected growth fits that room less what it already
  promised, and nothing while rejected; every other disk, the owner's own sandbox and a runner whose host writes no fresh
  reserve, keeps the checkout floor and the Windows drive's 5% line. The drive is then the host's to keep alone
  (`driveKeptByHost`): `readHistorySpace` drops ic's drive cap there, so the disk-pressure watch reaps, relieves and warns
  by the runner's own volume only, and a low C: is answered once, by the host's rejection, not also by the watch. Every job that writes the disk promises in one
  ledger (`disk-room/disk-ledger.ts`): a first checkout until it stands, and on a runner until its turn ends and its checkouts are
  measured (`runners/held-turns/turn-growth.ts`); an offload tree's run until it is measured and given back; a promise let go still
  counts against a host reading taken before it. Expected growth comes from what jobs really grew on that runner
  (`disk-room/job-growth.ts`, `/history/runner-growth.json`: the 90th percentile of the last dozen new trees, warm tree runs and
  checkouts after a turn, per repo), else the parent's figure, else a cautious default (20 GiB a new tree, 2 GiB a warm
  run, a checkout's files and main's build output). The runner tells its parent its room and why it refuses disk work
  (`RunnerFacts` `freeDiskMb`, `diskRefusal`), and the parent's placement (`runners/fleet-advice.ts`,
  `child-placement.ts`, the offload target) reads a refusing runner as full on disk with that reason, a runner short of
  one job's estimate as full and of three as busy, and ranks runners by room as part of headroom, until the host lifts it.
- Build output leaves a settled checkout (`conversations/worktrees/build-outputs/build-outputs.ts`, `conversations/registry/build-output-sweep/build-output-reaper.ts`): a
  landed one's an hour after the land, any other's after 6 hours idle, swept
  every 15 minutes; Cargo's `incremental/` caches go after an hour (2026-11-03: 16 GB of one shinobi checkout's 32 GB
  target was `debug/incremental`, the part only the same session's next edit uses). Each checkout is
  judged by its own conversation alone: a live turn, a background command or a child still at work in it keeps it,
  and nothing waits for the whole sandbox to be idle (2026-11-03: shinobi's twenty conversations kept a turn running
  67% of the time, the old idle gate never opened, and 51 checkouts grew 424 GiB of Rust `target/`). Build output is
  cargo `target/` and any folder Cargo tagged with its `CACHEDIR.TAG` whatever its name, gradle and flutter `build/`,
  `.gradle/` and `.dart_tool/` beside the file that makes their tool build there; each only if git ignores it and
  tracks nothing in it. Removal runs `rm` in a child at the command class's niceness and best-effort IO 7
  (`workload/workload-class.ts`), paced between folders. The checkout itself stays; the next build regenerates what
  went, and the rust-cache pack's sccache makes that minutes rather than ten. `node_modules` and
  `dist` are never touched, since in an isolated checkout they are overlay mount points. While the disk is short (`underDiskPressure`: the watch's level above ok, or a history volume under 200 GiB in total or
  50 GiB free; 2026-12-19, no longer settings) every turn's shell gets lean Rust builds, which put `CARGO_PROFILE_DEV_DEBUG` and `CARGO_PROFILE_TEST_DEBUG=line-tables-only` in every turn's shell
  (`agent/run/harness/turn-env.ts`), which override a repository's own debug-info profile, and `CARGO_INCREMENTAL=0` too (`rustIncrementalEnv`), which overrides a repository's own
  `[profile] incremental`. A disk I/O audit on rog (2026-11-24) found one sandbox's Rust builds wrote 173 GB of the
  engine's 197 GB in 4.3 h, each checkout's `target/debug/incremental/` (0.15–12 GB) rewritten on every compile, and
  sccache cannot cache a crate compiled incrementally. Off, it can cache the workspace's crates too; the cost is that a
  repeated edit and rebuild of one big crate in the same checkout recompiles it whole.
- Every checkout's Rust builds share one compiler cache (2026-11-17, the shinobi-society audit). Wherever the overlay
  installs a Rust toolchain or the Nix profile's declaration lists one (`intentic.rust`, `rustc`, `cargo`, `rustup`,
  rust-overlay's `rust-bin.…`, fenix; not tools such as `rust-analyzer` or `cargo-xwin`), and no overlay step sets a
  `RUSTC_WRAPPER` of its own, the daemon composes the `rust-cache` pack in front of the custom section
  (`environment/packs/rust-cache-pack.ts`, `image-packs/rust-cache.Dockerfile`): sccache 0.10.0, a
  `rustc-cached` wrapper as `RUSTC_WRAPPER` (named through the link `/usr/local/lib/rust-cache/sccache`, since the cc
  crate reuses the wrapper for a build script's C and C++ only under a cache's own name, so a bundled C++ library such as
  `duckdb`'s is cached too), and `SCCACHE_DIR=/history/cache/sccache` capped at 30 GB, so it reaches
  agent shells, tmux panes and subagents alike, survives restarts, and is counted by Settings → Storage as a build cache.
  sccache keys a crate by sources, flags and toolchain rather than the target directory, so a new conversation's first
  build takes every library crate some checkout already compiled; proc-macros, build scripts, binaries and the
  workspace's incremental crates still compile. The wrapper starts one server per mount namespace, on
  `/tmp/sccache-<namespace inode>.sock`: the server runs rustc with the paths it sees, and over the old recipe's one
  TCP server a second isolated conversation's build failed ("extern location for itoa does not exist", its dependency
  written into the first conversation's `target/`). It closes fds 7, 8 and 9, queue-run's gate and slot locks, so a
  server outliving its build by its 10-minute idle timeout holds no build slot and keeps no quiet run waiting at the gate. Plain rustc where the cache is out of reach: no `/history` (an image build, a fenced turn)
  or no sccache. Runners keep caches of their own. Memory admission still prices every Cargo build at `cargo-build`,
  since a hit rate is unknown until the build runs.
- Shared Cargo targets (off, and reached by no setting since 2026-12-19: a prototype, 2026-11-04, `conversations/worktrees/cargo-warm.ts`, which the `cargoWarm` option of `isolation.ts` turns on) make an
  isolated checkout's Cargo `target/` an overlay like the dependency mirrors: its lower a frozen copy of the main
  checkout's last finished build of that workspace (`/history/cargo-warm/<workspace>/<created>-<lock>-<toolchain>/`),
  its upper the checkout's own layer in `/history/overlays/<id>/`, so a checkout keeps only what it compiled itself. The
  copy is made behind a turn's plan when the main checkout's `Cargo.lock` or toolchain no longer matches the newest
  one, a profile at a time under Cargo's own `.cargo-lock` taken without waiting, by `cp -a --reflink=auto` and without
  `incremental/`; never by hard links, since Cargo rewrites its fingerprint and `.d` files in place. A layer stays on the
  snapshot it was first built over (`warm-lower` beside its upper) while it holds anything; an older snapshot goes once
  no mount table on the machine names it and no pin of it is under ten minutes old. Which units are reused is Cargo's
  own fingerprint call, so a snapshot only makes a build cheaper. Reuse is correct because every checkout is seen at
  `/work`, where the snapshot was built: a target copied to a checkout at its own path also measured fresh, but kept the
  other path baked into `env!("CARGO_MANIFEST_DIR")`. Measured on `_sandbox/netd` with `_shared/relay` (167 units,
  `-j2`, ext4): cold, 96 s and a 1,102 MB target; the snapshot, 5 s and 800 MB; a second checkout over it, 20 s,
  rebuilding only its 5 path crates, with a 486 MB upper of which 305 MB is `incremental/` (181 MB against 797 MB without
  it). Not measured: a large workspace such as integra's 32 GB target, a reflink filesystem, or many checkouts at once.
  Not covered: fenced conversations, the unprivileged agent domain, a target moved by `CARGO_TARGET_DIR` or
  `build.target-dir`, and turns with no namespace, all of which build their own `target/` as before. The build-output
  reaper frees a settled checkout's layers with the rest of its output (`releaseWarmLayers`: the incremental caches
  after an idle hour, the whole upper and its pin after the idle hours, never a layer a live overlay still mounts),
  leaves an empty `target/` alone since it is the overlay's mount point, and after any pass that freed something the
  sweep and the disk-pressure watch retire snapshots nothing reads any more (`retireAllWarmSnapshots`). The Storage scan
  counts a layer as its conversation's build output (`isWarmLayer`) and the snapshots once, with the checkouts, as
  protected as they are: a file clean of a snapshot a live overlay reads would corrupt every checkout reading it.
- A new checkout's Cargo targets start warm, without privilege (2026-11-19, the shinobi-society audit: 15 conversations
  rsynced a parent's `target/` by hand, 279 s for one copy). Behind a conversation's first turn
  (`agent/context/conversation-context.ts`), and for every base below, `conversations/worktrees/build-outputs/warm-checkout.ts`
  picks for each folder holding a `Cargo.toml` a lender: the spawned child's parent when it built there, else the main
  checkout or another conversation's checkout with the same `Cargo.lock`, one on the staging folder's mount (links)
  before one it must copy, the most recently built first.
  `build-outputs/warm-seed.ts` copies its target into a staging folder in `/history/warm-seeds/` and moves it into place
  by one rename only if the checkout has no `target/` by then. Every unit of a package a `Cargo.toml` in either checkout
  declares is left out, in cargo 1.100's `build/<package>/<hash>/` layout and the older `.fingerprint/`, `build/` and
  hashed `deps/` one, as are `incremental/`, uplifted files and `examples/`: Cargo judges a path crate by mtimes, and a
  copied record of a crate the lender built after the new checkout's files were written read as fresh (measured: a child
  ran its parent's uncommitted edit). `.rlib` and `.rmeta` are hard-linked (rustc and an sccache hit both replace them
  with a new inode, measured), everything else copied with `--reflink=auto`, all of it at the command class's priority
  under the lender profile's `.cargo-lock` with a 30-second wait (a build running there leaves the profile out). One
  seed at a time across the daemon, at most 8 GiB copied (links are free; a lender on another mount, like the main
  checkout where `/work` and `/history` are separate volumes, is copied whole), above the history volume's floor, within
  10 minutes. Not when shared Cargo targets are on, not for a runner's mirror, and never where git would not ignore the
  target. Measured on a 20-unit serde workspace (`-j2`, ext4, no compiler cache): cold, 4.4 s; seeded in 61 ms (35 MB
  linked, 37 MB copied), then 0.23 s, its 3 workspace units compiled and the 17 registry ones reused.
- `base` (`bin/base`, `conversations/worktrees/bases/`) is "before" in one command: a read-only detached worktree of the
  repository the shell stands in, at the fork point (`git merge-base HEAD <main line>`), `--at main` or any commit, at
  `/history/bases/<repo>/<sha12>/`, made under the repository's lock and Cargo-seeded as above. `base run <cmd>` runs a
  command there in the folder matching the caller's, exiting with its code (125 when there is no base); `base path`,
  `base ls`, `base drop`. One base per commit, shared: a conversation asking holds it (a file in `<sha12>.holds/`), it is
  restored to its commit whenever handed out, and it goes when its last holder lets go, at the hourly sweep once no live
  conversation asked for a day and nothing runs inside it, or under disk pressure, unheld and least recently used first.
  Nothing is mirrored into a base: a JavaScript base runs its own install there.
- The disk-pressure watch (`system/resources/storage/disk-pressure.ts`, 2026-11-03) reads the history volume once a
  minute. Under 15% free (or by its share of the disk, below) it removes settled checkouts' build output
  at once, landed ones first and then the longest idle, until the volume is back over it. Still short, it goes on to
  its reliefs (2026-11-12), in order and only while the disk stays short: the main checkout's
  Cargo `incremental/` caches (`build-outputs/main-incremental.ts`; none while any Cargo or rustc runs) and then its whole
  build profiles nothing built, read or ran for a week (`build-outputs/main-stale-output.ts`, 2026-12-22: 14 GB in four
  cross-build profiles of one repository, last used six weeks before), both in every repository under the workspace root,
  nested ones included, then base
  checkouts nothing runs in (`bases/base-checkouts.ts`, made again by the next `base` that asks), then the reference
  shelf's full clones made blobless (`storage/reference-shelf/reference-clones.ts`), then the agents' Docker where its data root shares
  the history volume's filesystem (`capabilities/handlers/docker-storage.ts`: unused build cache, dangling images,
  stopped containers a day old, unused images a week old; never a volume, and never a container of a compose project,
  stopped or not, so no image a stack's containers were made from either; the daily prune spares them the same way), then browser captures and artifacts untouched for a
  week, oldest first, by the Storage cleaner's own rules (`storage/pressure-reliefs.ts`), except what a conversation
  names (below). An artifact folder over 1 GiB is
  dated run by run, one level down (`storage-catalog.ts` `shelves`, 2026-12-22): new runs landing in it kept a folder of a
  hundred old ones young for ever. The last only where the workspace shares the history volume's
  filesystem, since freeing a separate disk gives the history volume nothing. Under 10% and under 5% it
  tells the sandbox's owner and maintainers once per level, whatever the threshold, with a push
  (`notifyIfAway` at 10%, `notify` at 5%) and a "disk is nearly full" row at the head of the sandbox's attention
  list, saying what is left, what it removed and what holds the most, with a Clean press; the Windows host disk hint
  (2026-11-22) also clamps this reading and names the limiting drive. It says so again only after
  the disk has been back over the threshold. Sandboxes on one computer share its disk, so whose cleaning starts first goes
  by who holds the most (`storage/disk-room/disk-share.ts`, 2026-12-22): one holding more than an equal share of it starts at 20%
  free, one holding less waits for 10% while another is over, and each cleans back to 15% at least. The shares are the
  host's own measurement (`HOST_SANDBOX_SLUG` in `/run/intentic/host/reserve.json`); without one, or once it is a week old,
  15% as before. `GET /system/disk-pressure` answers from its last reading, and the `disk` runtime
  domain says when that moved. Hourly, a Cargo-tagged folder in `/tmp` (an agent's `CARGO_TARGET_DIR`) that no build
  wrote to for a day and that no running process names (argv, cwd or `CARGO_TARGET_DIR`) is removed the same way
  (`conversations/worktrees/build-outputs/tmp-cargo-targets.ts`). Not on archive of the conversation that made it: every Claude
  Code turn writes the shared `/tmp` as the same user, so a folder there cannot be traced to its conversation.
- (2026-12-23) **What a chat names stays reachable** (`sessions/record/named-artifacts.ts`). An agent names its files however it
  likes: a bare `cut-over.md`, a path from the artifacts folder, a folder, a `file://` address. As a turn ends, each name
  in its words is looked up once under `.intentic/records/artifacts/`, among the paths its own tool calls and the
  conversation's earlier ones touched, and what it stands for is kept on the message (`TranscriptRow.artifacts`), so a
  link means the same file however the workspace moves on. The lookup has three seconds and never fails a turn; a name it
  missed, and every message older than this, is resolved when it is pressed (`workspace/files/resolve-reference.ts`: the
  code first, then the artifacts folder; a path that spells that folder out is looked for nowhere else).
  The same names decide what the automatic cleaning may take: the week-old sweep and the disk-pressure relief both keep
  an entry a conversation names, whole up to 256 MiB, and past that its named files alone (`storage/storage-clean.ts`).
  Deleting from the Storage card is the owner's own choice and takes named files too. The names of every conversation are
  read back from its record, kept in `/history/named-artifacts.json` by the record's size, and made again when that file
  is gone. Before this, every reference in 2,500 conversations' closing words that had gone dead was over a week old:
  241 files the relief had removed, and 131 more were on disk under a name nothing could resolve.
- Claude Code's session store shared by every unfenced conversation (`.intentic/records/sessions/claude/projects/`) is
  kept compressed where it went cold (`sessions/cold-sessions.ts`, 2026-11-12): on shinobi 4.1 GB of its 6.6 GB was
  transcripts and `subagents/agent-*.jsonl` nothing had written for over a week. Hourly, a session whose files all sat
  unwritten for `COLD_SESSION_MS` (7 days) has each rewritten as `<file>.jsonl.zst` beside it, checked against the
  bytes read, mode and mtime kept, at most 2 GiB a pass; never one a conversation is running, queued, held or armed
  on, one the History list shows, one a reader asked for within the week, or a file any process holds open. Claude
  Code and the SDK read only plain `.jsonl`, so every daemon reader thaws a session by its id first
  (`sessions/session-freeze.ts`, `thawClaudeSession`): a turn before the CLI resumes it, the session probe before
  that, cold trim and the hand-off's copy, the history and interrupted-turn reads, a subagent's transcript, a handle
  lookup and the jail's move. Fenced and jail stores stay plain. `zstdcat` reads a compressed one by hand.
- Data retention (`retention/retention-sweep.ts`, 2026-10-13) makes `settings.retention` real, on the same clock:
  each positive `*Days` DELETES that kind of copy once it is older (nothing is archived or set aside first). Restore
  points default to 30 days, converted documents (caches) to 30 and raw command output to 14 (2026-12-19), the rest to 0;
  zero runs nothing. Every save wrote each key, so a stored zero from before could not tell a choice from the old
  default: each of those three keys was renamed once (`restorePointKeepDays` 2026-10-18, `cacheKeepDays` and
  `rawOutputKeepDays` 2026-12-20), its old zero taking the new default, and a zero saved under the new name stays. A
  document's shadow deleted that way is made again when something reads it, or by the keeper's sweep after the next boot.
  Transcripts (`conversations/registry/transcript-retention.ts`): a conversation whose last message is past the window goes the way the archive's Empty takes it, its checkout, rows,
  history unit, runtime session files, transcript backup, pages, uploads only it named and phrase-index rows, with no
  tombstone left; one running, queued, held, asking, holding unlanded work, or the parent of a child that stays is
  kept. Restore points (`history/restore-point-retention.ts`): cut with git's shallow boundary at the newest snapshot
  before the window, which stays hidden as the state later points restore to, then `gc --prune=now`; a deleted
  repo's scope with nothing newer goes whole. A live scope's newest snapshot always stays visible. Pruning's git work
  has a thirty-second budget; interrupted collection is retried on the next pass. Privacy vault: found values not matched since (`seen`, kept to the day)
  and the masked pictures beside them; taught lists stay until forgotten. Caches (fileq's `derived/`, `rendered/`,
  `derived-blobs/`, thumbnails) and raw output (`logs/raw-output`, `output-cache`, `terminals`, and each overlay's) by
  write time. A stopped listening session's folder follows `transcriptDays`, and its recording follows
  `AUDIO_KEEP_RECORDINGS_DAYS` (`hosts/audio/listening.ts` `expire`), both counted from when it stopped. Hourly, restore points daily, and everything within a tick of the settings changing; each run logs
  what it deleted per kind (`RetentionPass`), the seam an audit trail connects to (`record`).
- Document shadows (`derived/shadow-keeper.ts`, 2026-10-13): every pdf, docx, xlsx, pptx, odt, ods, odp, rtf and
  epub in the main tree keeps a current text shadow under `.intentic/local/cache/derived/`, so agents can search what
  documents say without anyone having opened them. A minute after boot one sweep walks the tree (skipping
  `node_modules` and the other ignored dirs, `.intentic`, `refs/`, agent worktrees and browser profiles, and files
  over 200 MB) and hands every document whose shadow is missing or stale to `fileq derive --ocr-pages 500`; then the
  workspace watcher's batches re-derive what changed and drop the shadows of what went. Stale is judged without
  hashing: the shadow's recorded source size and mtime, fileq's current deriver stamp (`fileq stamps`), and whether
  its OCR stopped short of 500 pages. It runs one fileq at a time under `nice`, in the same two slots interactive
  renders use (`derived/fileq.ts`): the keeper holds at most one and never takes one an interactive render is waiting
  for. Stopping the daemon, or switching the setting off, stops the fileq run in hand rather than letting its batch
  (hours of OCR, for long scans) finish; switching back on sweeps again. A file fileq refuses is not asked again until
  it changes; more than 20 000 documents is logged and not swept.
  The `documentSearch` setting (Sandbox ▸ Agent ▸ Tools, on by default) switches it off, and with it the
  `RIPGREP_CONFIG_PATH=/etc/fileq/ripgreprc` every turn's shell gets (`derived/search-env.ts`), which makes plain `rg`
  read documents through fileq's preprocessor. Claude Code's Grep tool runs its bundled ripgrep with `--no-config`
  (read off 0.3.296's binary), so it would skip documents; the same env sets `USE_BUILTIN_RIPGREP=0`, which makes it
  run the image's `rg` instead.
- An empty search says what one changed switch would have found (2026-11-26): a Grep that found nothing
  (`agent/verification/search-probe-hooks.ts`, a PostToolUse hook placed like the edit checks, entering an anchored
  turn's namespace) and the search box's empty answer (`workspace/text-search.ts`, in its `note`, within 600 ms) run
  `@intentic/text-search`'s probes: any case, gitignored files, the pattern as plain text, naming up to three files each.
  Shell `rg` and `grep -r` get the same line from the output filter (output-cleaners' `search-probes.mjs`), for every
  runtime whose shell runs through the terminal panel; Pi's own `grep` tool is not probed.
- netd's two sockets (`INTENTIC_NETD_SOCKET`, `INTENTIC_NODE_SOCKET`) leave the daemon's environment once its
  netd door has dialled them, and the tmux server's, so no agent-spawned child inherits them (2026-10-05).

- `agent/` runs one turn: its prompt, tools, provider seam and the pipeline in `agent/run/stream-agent.ts`.
  Guidance has one factual form describing tools, environment, enforced boundaries and owner settings.
  Hooks deliver check findings and enforce gates; they do not prescribe how the model works.
  There is no lean/full guidance experiment, checklist reminder, search-use notice, install reminder or rule-saving note.
  `conversations/` is what turns belong to: the actors, the registry, each conversation's worktree and its land.
  `system/` is this container and its link to the platform: boot, resources and memory admission, TLS, listeners and
  the platform client. `sandboxes/` creates other sandboxes on the owner's account, removes them, and (2026-11-11, `sandboxes move`,
  `move-gate.ts`) moves one between two of the owner's computers: resolved from the readings held, refused when either
  computer lacks `sandbox-move`, `sandbox-move-pq` (its `ic` speaks only the classical channel) or "Manage sandboxes", when they are one computer, when it is already moving, or when it is this sandbox; then
  the source's read-only plan, the owner's card naming the size and the downtime, and the two machines' `ic` runs
  (`move-run.ts`) copying it to each other end to end encrypted, this daemon carrying only their public keys between the flows and, when
  they cannot dial each other, pumping their ciphertext through two `devices reach` tunnels (`move-relay.ts`). The editor's
  Devices page reaches the same gate and run through `sandboxMoves.plan`/`start` (2026-12-09, `editor-move.ts`,
  maintainer-floored like `system.manageDeviceSandbox`): no card, since the press is the consent; a plan answering
  warm/base/self and an offline estimate, a refusal naming the computer's switch or update that fixes it; `whenIdle`
  passed only between two `sandbox-move-warm` computers; and it may move this very sandbox, direct only (the relay stops
  with it), saying `handover` before the source stops it. (2026-12-15) `sandboxMoves.evacuatePlan`/`evacuate`
  (`evacuate.ts`) empty a computer: each sandbox through that same editor move, one at a time, the page's own last,
  refused before anything stops when what they hold does not fit the target's engine with a tenth of its disk kept free, a failed
  one left where it was while the rest go on. `sandboxBackups.*` (`sandbox-backups.ts`, same floor) is a computer's
  Backups section: `toFolder` backs its sandboxes up onto a drive one after another (`backup-to` per sandbox, run to its
  end whether or not the page still reads), `inFolder` lists what a folder holds, `kit`/`openKit` make and open the
  recovery kit of its keys, `daily` sets its daily round (off until the owner turns it on), `deleteHere` deletes the one
  backup it keeps of a sandbox on its own disk (`backup-delete`), and `restore` makes a sandbox there from its drive backup as
  itself, refused while that sandbox runs on another connected computer or answered the platform in the last ten
  minutes. `links/` hands tasks to the
  sandbox's contacts and takes theirs (docs/architecture/links.md), and `bin/contacts` is the agent's one command toward them all; `hosts/` holds the owner's own computers,
  desktop sync included.
- Each subsystem declares its part of `Services` beside its code (`auth/auth-slice.ts`,
  `conversations/conversations-slice.ts`, …) with the builder that makes it from typed dependencies
  (`createConversationsSlice`, `createGitSlice`, …); `composition.ts` calls the builders in dependency order, so a new
  service in a slice is written in that slice's file. Members that would close an import cycle there are built in
  composition, named by the builder's `Omit`.
- The privacy shield (`privacy/`, on for a sandbox that never wrote a policy, which since 2026-11-04 is a new one; a
  sandbox from before has an off policy written down at boot, `settings/earlier-defaults-step.ts`) keeps
  personal data from model providers the owner does not trust. Every runtime whose model requests go to a base URL the daemon names (the Claude Code loop for
  every provider, Codex, OpenCode's Grok and Gemini) is pointed at one gateway route, `ALL /privacy/gateway/<session>/*`,
  whose signed session names the provider and the only upstream it forwards to (`privacy/gateway/`). A stored Claude
  account's turn is pointed there with the shield off too, its session bound to the account and its token's digest,
  for the account's current token to go in place of the one the CLI started with while that turn runs. For an untrusted
  provider it replaces what the detectors ([`@intentic/privacy-detect`](../privacy-detect)), the vault of known values and, with the `privacy` image
  pack, a local name model find with tokens like `⟦PERSON_3⟧`, and restores them in the answer as it streams back, so
  the agent's tools run on real values while the provider reads tokens. What the model wrote itself (its replies and
  the calls it made, sent back with every request) gives nothing a new token: a name it made up goes back as it wrote
  it, and only what the vault already holds goes back as its token (`Masker.own`). An answer has only the tokens its own
  request carried read back; one the model made up stays as written, the Claude Code call that holds it is refused
  before it runs, and daemon.log names it (`privacy/gateway/coined-calls.ts`). An image still goes as an image: its text is
  read on this machine by PaddleOCR ([`@intentic/ocr`](../ocr), the pack's PP-OCRv6 models) and every stretch found to be personal data
  is painted over with its token (`privacy/image-mask.ts`); one that cannot be read is held back, and an animation goes
  as the one frame that was read. A PDF goes as its
  masked text, or is withheld. The vault (`privacy/privacy-vault.ts`) keeps one token per value for the whole workspace, beside the
  credentials, so a resumed or handed-off transcript masks to the same bytes. Forgetting a taught list deletes its
  values from the vault, raw value and all, and an older vault's forgotten entries leave with its next write
  (2026-10-13; before, forget only stopped the matching): their tokens no longer resolve. Cursor, whose wire is its own, is read
  through the hooks the daemon owns instead (`runtimes/cursor/cursor-shield.ts`): its prompt and instructions masked,
  a file read holding personal data refused for the shell, each shell command's output masked through the hook
  script, the tools that read past both withheld, MCP behind the masking proxy `ALL /privacy/mcp/<session>`, and its
  tokens restored in the transcript; only personal data in the rules it loads itself (AGENTS.md, `.cursor/rules`)
  refuses a turn (`privacy-instructions`). A runtime the shield cannot read at all (ACP agents, Pi) is refused on an
  untrusted provider (`privacy-unshielded`) before a word is read, which the refusal and the chat's strip above the
  composer both say; the owner can let a provider read one conversation as it is (the policy's `conversations`, read
  by the turn's door and the gateway alike) instead of trusting it everywhere. A helper job's sealed request is read whole instead (`privacyShield.seal`): on such a
  runtime what its prompt holds is masked here and the answer's tokens restored, and a prompt holding nothing goes as
  it is. Children stay off runners, and a native push or a public
  share carries the kind of data instead of the data: a share's pictures are painted over with it, or left out where
  they cannot be read, and published under numbers rather than their file names. The policy lives off the workspace and only the owner changes it; the agent's `privacy` CLI can only teach
  it a dataset's values.

- Push (`push/`) tells a member's registered devices when the agent wants them: a browser over web push, encrypted to
  it end to end, and a native app through the platform's relay. A web push channel is dropped on its push service's
  403, 404 or 410; a relay channel only on the relay's own marker that it is gone (sandbox-contract
  `RELAY_CHANNEL_GONE`, `push/senders/relay.ts`), since a proxy in front of a platform that is down answers 403s and
  404s too. Apple is handed the words, after the privacy shield's redaction. An Android app is handed only the tag, the in-app path and which sandbox, and reads the words back over its
  own session from `GET /push/notification?tag=`, which answers only a member the notification was sent to. They are
  kept in memory (`push/sent-notifications.ts`), the newest 200 tags for a day, so after a restart the route answers
  not found and the app draws its own words.
  Every send names who it is for (`push/push-audience.ts`), and nothing goes to the whole sandbox. A conversation's
  news goes to the people who took part in it: its owner, its starter, and everyone who sent it a message, answered
  one of its cards, asked to land it or was named in a message with `@` and their address
  (`conversations/people/`). Each person can choose how much reaches them: everything, only the cards waiting on them,
  or nothing (`agents.notify`). The rule lives in sandbox-contract `schemas/agent-people.ts`, which the editor's
  tab, chime and Agents badge read too. A card in a subagent waits on the people of the conversation at the top of its
  family. A card nobody took part in, or that everyone turned off, goes to the sandbox's operators (owner and
  maintainers). A credential card goes to the approvers it names. A finished subagent, and a conversation an outside
  message opened, push nothing. The sandbox's own news (disk, another copy of the sandbox holding its address, held
  wakes and link tasks) goes to the operators. A refused Back up goes to whoever pressed it. An automation's notices
  go to whoever made it (`createdBy`). Before sending, the sender checks each device's person against the roster as it
  stands, and against the conversation's visibility (`auth/fleet-scope.ts visibleTo`), so a guest, a fenced member, a
  reader a seal keeps out or someone taken off the roster hears nothing about it. A device registered before devices
  named their person hears only the sandbox's own news, until a signed-in editor that asks after it claims it.

- Speech runs on this machine in both directions ([`@intentic/speech`](../speech), its routes in `speech/`), each in a
  child process of its own over `sherpa-onnx-node`, so a model's memory goes back to the box when it idles and a native
  crash takes down only that process. Dictation (`transcribe.ts`) hears the composer's microphone and Discord's calls: Parakeet for 25
  European languages, baked into the standard image, and Whisper for the rest, fetched the first time one is spoken.
  The same live wire hears the editor's wake word (`settings.voice.wake`, "Leon" unless changed): a device that listens
  sends only each phrase's first seconds, asking for finals alone (`guesses=0`), and the whole phrase only when it opens
  with the name. Every device of one person hears the same call, so the first to claim it (`POST /speech/wake`, held in
  memory per member) acts on it and the rest stand down.
  Speaking (`voice/`, its routes in `speech/voice/`) reads replies aloud for the editor's player (`GET /speech/say`, a socket) and Discord's
  calls (`POST /speech/say`). The voice is picked from the text's own language: the owner's pick for that language
  (`settings.voice.voices`), else their own provider (ElevenLabs, Cartesia or Deepgram, its key a stored secret)
  where it speaks the language, else Kokoro for the eight languages it speaks and a Piper voice for 33 more, fetched
  from sherpa-onnx's release the first time a voice of them is asked for. A provider that fails part way through
  hands the rest of the text to the local voice and says so. Text is made speakable first (`voice-text.ts`): code
  and tables announced rather than spelled, paths and links said short. A hands-free reply is shortened to a few
  spoken sentences by the `spoken-reply` model job, or cut to its opening words and closing question when no
  model is set for it.

More: [subsystems](docs/subsystems.md) (how the parts connect), [environment](docs/env-contract.md) (what the daemon
reads at start), [debugging](docs/debugging.md) (logs, diagnostics, state on disk).

## The sandbox's environment

A sandbox runs the Intentic image plus an overlay the daemon composes (`src/environment/overlay.ts`): the pinned
`FROM`, the fragments of the capabilities turned on, and the owner-approved custom section
(`.intentic/config/environment.custom.Dockerfile`). Nothing writes that section but an approval. A tool reaches it as
one draft in `.intentic/config/environment.d/`, approved on a card in the chat or on the Environment card (at once,
without a card, under Comfort guardrails), and is in the container after the next rebuild.
Or without one (2026-12-09): when the approved overlay only adds steps after the ones the container already runs (no
step edited or removed, no `# intentic:runtime` change), `environment/live/live-apply.ts` says so on `/environment`
(`liveApply`) and the Environment card, like the tool's own card in the chat, offers **Apply now** first, with
**Rebuild instead** beside it. The press goes through the rebuild
wait with `live` (`hosts/idle/rebuild-when-idle.ts`), which hands `apply` to the device at once, since nothing
restarts; a yes the guardrails gave applies it the same way where `sandbox.restart` is allowed. On a hosted sandbox
the same wait (host `intentic`) asks the platform for the build itself once no agent is mid-turn and follows it until
the machine switches (`system/updates/hosted-self-change.ts`); it never applies live. The device's `ic sandbox
apply` has the last word. It leaves a marker in the container (`/var/lib/intentic/live-environment.json`), which
`environment/live/live-environment.ts` follows: `runningBuild` then reports the applied overlay, the drift sweep counts
installs from the apply on, and the new `ENV` values go into the daemon's environment and the tmux server's, so every
program started afterwards sees them. Shells and turns already running keep the values they started with. Two ways file a draft:

- **Recurrence**, for an agent's experiments. The command gate records every image-scoped install in the
  runtime-install ledger (`runtime-installs.ts`); the drift sweep checks the live container really has it (`drift.ts`),
  and once a second session installed it, `auto-drafts.ts` writes the step where it follows from the package name
  alone (apt, cargo, rustup, npm, Playwright). One session is read as an experiment and drafts nothing.
- **By name**, for an app someone asked for: `environment install <package>` (`bin/environment-apps.mjs`) apt-installs
  a Debian package into the running container at once, then asks with the app instead of steps. The daemon writes
  the step (`apps/apps.ts`: the drafter's own apt step under a `# intentic:app apt <package>` line) and files it like
  `environment propose`, and the ledger marks the install explicit (`explicitAt`), so the drafter never drafts it a
  second time and the card's runtime rows leave it out. `environment remove` uninstalls it and takes the step back out:
  a draft nobody approved is withdrawn on the spot, an approved one goes on a card of its own, since approved steps
  are the owner's. A package the image came with is uninstalled only when `environment install` declared it.
  `environment list` reads the marked blocks on the main tree.

### The Apps view's Linux apps (2026-12-21)

The editor's Apps view asks several sources what can be installed where (`native-apps/native-apps.ts`). The sandbox's
own Linux apps are the `debian` source, in `src/native-apps/debian/` and wired to the real system in
`native-apps/sources/debian-source.ts`. Everything it reads or runs goes through one `LinuxAppsSystem` object, so the
logic is tested with no apt, dpkg or display.

- **The catalog** (`linux-catalog.ts`) lists about forty popular apps with every package id they really have (Debian trixie,
  Flathub, winget, Homebrew cask). An id the Windows apps extension's catalog also has is spelled as that catalog spells
  it. The catalog is a TypeScript module rather than JSON because the image ships `dist/` without `src/`.
- **A fit** says how a listing would run here: always "Debian package". `works`, `issues` or `blocked` come only from a
  real run on a sandbox's desktop (`checked.ts`, with shots in `shots.ts`); every other listing is `untested`. A 3D
  game is `blocked` while the sandbox has no GPU, and the lift is a GPU capability.
- **An install by name** takes the same steps `environment install` does: apt-get with `--no-install-recommends`, then
  the app is declared in the environment so a rebuild keeps it. The source proposes and approves the draft at once,
  because the owner's Install press is their yes, and audits it as `environment.approve`.
- **Jobs** are held in memory and run one at a time, because apt and dpkg share one lock (`jobs.ts`). They outlive a
  page reload, and finished ones are kept for a while.
- **Cancelling a job** stops a download. Once dpkg has started, the cancel waits for it to finish and then removes
  what it installed, because a half-configured package is worse.
- **A removal** runs `apt-get remove`. It also takes out the dependencies that only this removal left unneeded, but
  never ones an earlier removal orphaned.
- **The dock** lists the installed apps, read from the same desktop entries `system.screenApps` reads. It leaves out
  the entries of the Windows apps extension. `running` comes from the process table.
- **A `.deb` or `.AppImage` from the workspace** installs without a declaration. AppImages unpack under
  `/opt/intentic-appimages`, not `.intentic/`, so a rebuild drops them just as it drops a `.deb` installed from a file.
- **Opening** (2026-12-22) starts the app in a window of its own on the screen of the computer the sandbox runs on
  (`on-screen`, above) wherever that screen is there, and on the sandbox's desktop, for a Browsers tab, everywhere else.
  A caller picks one with `where`: the editor says `desktop` for a reader who is not at that computer. An app that finds
  no X display there is started again with one of its own, where the `xwayland` pack is in the image. One that ends with
  an error in its first 15 seconds opens on the desktop from then on, and the dock says so on it.
- **Quitting** (`POST /apps/stop`, `native-apps/quit.ts`, 2026-12-22) asks the app to close, as its window's close
  button would: dialogs over it first, then its windows. It answers whether the app still runs and, where it asks
  something back (unsaved work), the window it asks in. With `force` its processes are ended. The app is named by its key,
  or by a window on the sandbox's desktop, which ends a program an agent started too. Closing a Browsers tab ends nothing.
- **Opening on the sandbox desktop** waits up to 20 s for the app's main window. A splash screen or a first-run dialog
  is skipped where xprop can tell it from the main window.

What the smoke run showed (2026-12-21):

- GIMP, Inkscape and KeePassXC work.
- Audacity edits audio, but a sandbox has no sound device, so Play fails.
- VLC refuses to start as root, and every app in a sandbox runs as root, so it is `blocked` and its install is refused.

### The Nix profile (prototype, 2026-12)

The overlay is built FROM the image, so each new image misses every one of its layers and reinstalls the whole
environment, and any change recreates the container. `environment nix add|remove|switch|rollback|list|generations|clean`
(`bin/environment-nix.mjs`) keeps CLIs and toolchains from nixpkgs out of the image altogether:

- **The store** is `/nix`, which must be a real mount (Nix refuses a symlinked store). ic mounts a volume of the sandbox's
  own there (`intentic-nix-<slug>`, `_hosts/ic` `nix_store.rs`) from its next recreate, and from the start on a runner
  `ic runner up` makes. Before that, a container that may
  mount (privileged, or a hosted VM) binds `/history/nix` onto `/nix`, on first use and again at every boot
  (`environment nix boot` in `docker-entrypoint.sh`, skipped without node in a sandbox that never used Nix). An
  unprivileged container without the volume says Nix is unavailable and points at the overlay. Never one store shared
  between sandboxes: root in one could rewrite store paths another runs.
- **A detached store**: only ic releases after 1.444.0 mount the volume. An older one's recreate starts the container
  without `/nix`, and the store is left whole in its volume but out of reach (rog, 2026-12-09: a rebuild relayed to the
  device's released ic 1.444.0 detached a 23 GB store, and every Nix tool vanished without a word). So the first time
  `environment nix` sees `/nix` as the volume it writes `/history/environment-nix-store.json`, and from then on that
  volume is the only store (`storePlace` in `bin/environment-nix-store.mjs`). A container without it, or with
  `/history/nix` bound there by an older image, is not given a second store: `list` says the volume is not mounted, its
  packages are still in it, and a restart or rebuild through an ic newer than 1.444.0 brings it back; `add`, `remove`,
  `switch`, `rollback`, `generations` and `restore` stop with the same words, and the boot binds and rebuilds nothing,
  saying so on stderr and in the restore log. The daemon keeps it from happening in the first place: a relay that would
  have the device's ic make this sandbox's container again (update, rebuild, rollback, a shape applied now, a start or
  restart applying a saved shape, reconnect, a move onto that computer) is refused before it is sent while the store is
  on its volume (mounted, or remembered) and the device describes an ic of 1.444.0 or older
  (`src/hosts/flows/nix-volume-gate.ts`, in `manageDeviceSandbox`). The refusal names the device and its ic and says to
  update that computer's Intentic agent; the Environment card's Rebuild shows it at once instead of first waiting for the
  agents. A working-tree ic (`0.0.0`) counts as one that mounts it; a device that does not say which ic it runs is let
  through, and logged.
- **Nix itself** is bootstrapped into the store on first use (`bin/environment-nix-store.mjs`), not into the image: the release tarball pinned by version
  and SHA-256, its store paths copied in and registered the way its own single-user installer does, and set as the
  profile `/nix/var/nix/profiles/intentic-nix`, so no GC takes it. Single-user as the container's root, no daemon, no
  build users, flakes on, cache.nixos.org with its signing key (`/etc/nix/nix.conf`, written again at every boot since
  `/etc` is the container's layer). The build sandbox is off where the container refuses it (below).
- **The declaration** is the workspace's `.intentic/config/nix/` on the main tree: `flake.nix` (written once; a
  `buildEnv` of the packages, with their `dev` outputs for pkg-config), `packages.nix` (`add`/`remove` rewrite only the
  list between its marker lines), `config.nix` (nixpkgs settings: unfree and the Android SDK's license are refused until
  set there) and `flake.lock`, which pins nixpkgs (`nixos-26.11`) through the `intentic` input ("The Intentic flake",
  below). It is built as a `path:` flake, so git need not track it: a declared state path (`.intentic/config/nix/` in
  `workspace-state.ts`), untracked and carried, which an isolated turn sees as the main tree's.
- **Generations**: a switch is `nix build --profile /nix/var/nix/profiles/intentic`, one new generation linked beside the
  others and the profile symlink flipped; a build that fails leaves the profile and the declaration as they were. Each
  generation carries the declaration it was built from (`share/intentic-environment/`), so `rollback`
  (`nix-env --rollback`) puts it back in the config folder too and the next switch builds what runs. The generation links
  are the GC roots. Mutations run one at a time under `flock`. Once a day (`nix-clean-chore.ts`, 2026-12-22)
  `environment nix clean` deletes every generation but the current one and then what nothing refers to (`nix-store --gc`,
  which spares what a running process still uses), so `rollback` undoes a change of the last day and no further.
- **The store is a cache of the declaration**: a start that finds packages declared and either no profile for them (a
  new volume, a store left behind by a move), a profile lacking some of them, or a store whose Nix is another
  processor's (read off its ELF header) runs `environment nix restore` in the background, logged to
  `/history/logs/environment-nix-restore.log`: it empties a foreign store, then switches. A runner does the same after a
  turn's sync from its parent brings a declaration its profile is behind (`src/environment/nix/nix-catch-up.ts`): one
  restore at a time, tried once per declaration, so a turn that follows an `environment nix add` on the parent finds
  the tool there once the rebuild ends, and a build that fails is not retried on every turn. A volume that arrives empty is still the store and is rebuilt into; a remembered volume
  that is not mounted at all is not (a detached store, above). A move to a computer whose engine reports another
  architecture leaves the `intentic-nix-<slug>` volume out of the stream and makes it empty there (`_hosts/ic`
  `device_move/mod.rs`); a move between computers of one architecture carries it, so the tools are there on arrival.
- **PATH**: the profile's `bin/` (and Nix's own after it) go after Intentic's dirs and before Debian's, so a Nix toolchain
  wins over the image's Debian one but never shadows an Intentic CLI in `/usr/local/bin`. A turn's PATH gets them there
  (`src/agent/run/harness/turn-env.ts` through `src/environment/nix/nix-profile.ts`, read per turn, while `/nix` exists);
  every shell gets them from `bin/environment-nix-path.sh`, sourced by `/etc/profile.d/50-intentic-nix.sh`,
  `/etc/zsh/zshenv` (a terminal's non-login zsh) and `/etc/bash.bashrc`. The daemon's own PATH gets them LAST
  (`bootstrap/daemon-env.ts`): what it runs for itself (git, node) stays the image's, which a package in the profile
  must never change under it, and a tool only the profile has is still found by what it starts. The profile path never
  changes, so a switch needs no restart.
- **The rest of the environment**: the auto-drafter drafts no overlay step for what the profile provides
  (`nixProvided`: the command is the profile's, or it was installed with a cargo or rustup only the profile has, which
  an overlay step built FROM the image would not find), the card's runtime-install rows leave those out too, and the
  Environment card lists the profile as one row
  (`nixProfileItems`, off the current generation, no probes), and draws itself for the profile alone on a sandbox with no
  overlay (`GET /environment`'s `nixProfile`, `nixProfileState`). No owner card: like a runtime apt install it runs as the
  container's root and changes nothing outside the sandbox. One thing in the profile still reaches the overlay: a Rust
  toolchain in `packages.nix` composes the `rust-cache` pack there (the compiler cache, above), so a Nix rustc is
  cached from the next rebuild on.
- **Nix before the overlay**: `environment propose <tool>` first runs `environment nix suggest <tool>`, which evaluates
  `nixpkgs#<tool>` at the workspace's pinned nixpkgs (`--inputs-from` the declaration). Where it exists, and the name is
  not a container engine or a GPU stack (`OVERLAY_ONLY`), nothing is filed and the answer (exit 4) names
  `environment nix add`; `--overlay` files the steps anyway. Without a store (a container from before the volume) the
  overlay is the way, as before. An opt-in pack whose tools were proved from a Nix profile (`PACK_NIX` in
  `bin/environment`: office, 104 s to add on a real sandbox, its `soffice` converting with Liberation fonts embedded) is
  answered the same way for `--pack`. The packs the image bakes stay baked: they are small, sit in the `tools` stage that
  rarely changes, and are there offline from the first boot.
- **From the overlay to the profile** (2026-12-09): a sandbox made before the profile still carries its CLIs and
  toolchains as hand-written custom blocks. Choosing what replaces one (attributes, licences, whether the workspace still
  builds) is judgment, so an agent does the move, following the environment skill's "Moving overlay blocks to Nix". The
  daemon holds it to evidence (`src/environment/nix/nix-coverage.ts`). `GET /environment/nix-coverage`, which agents
  reach as `environment retire --check` (`bin/environment-retire.mjs`), says what each approved block gives: the commands
  blockTools names, the bin files dpkg lists for its apt packages, every executable in a directory its `ENV PATH` adds,
  and its other ENV variables. Each command is listed only where the container has it now, and the base image's own apt
  packages (its `Dockerfile` and baked packs) are left out. `environment retire <block> --by <attrs>` is an environment
  need with `remove` and `replacedBy`, refused unless the block is approved, each attribute is declared and in the current
  generation, and every command and variable the block gives is in the profile's `bin/` or `env.d`, or is named in
  `--without`. Taking out a hand-written block stays the owner's yes, on a card or by their guardrails, which also start
  the rebuild as they do for an addition. Until then, the image's copy still runs wherever it sits ahead of the profile on
  PATH. `environment retire <block> --keep --why` records a block that stays (`.intentic/config/nix/keep-in-image.json`).
  `GET /environment`'s `nixMigration` names the blocks that could still move. That list leaves out blocks that read as
  the image's alone (a GPU stack, a service, a container engine, a vendor `.deb` or repository, an app installed by name)
  and blocks that were kept. It is only sent while a store is mounted at `/nix` or a profile exists. The Environment card
  turns it into a "Move to Nix" offer that opens an agent with that brief (`NixMigrationOffer.vue`).
- **The build sandbox** is on only where it can set itself up (`buildSandboxWorks` in `bin/environment-nix-store.mjs`,
  the steps Nix takes in miniature: a private mount namespace, a tmpfs, `pivot_root`). A sandbox as ic runs it by default
  refuses `pivot_root` under Docker's seccomp filter even with `SYS_ADMIN`, and Nix's own `sandbox-fallback` does not
  catch that, so the first `add` in a real sandbox failed on "cannot pivot old root directory" until `nix.conf` said
  `sandbox = false` there (rog, 2026-12-09).
- **Shadowed commands**: `add` names any new command that a dir ahead of the profile on PATH (Intentic's, `/usr/local/bin`)
  also has, since that name keeps running the image's copy (`jq` and `rg` are both in the image's `/usr/local/bin`).

Proved on a hosted-shaped Fly machine too (2026-12-09: `SANDBOX_VM=1`, one volume at /data, the checkout's image): the
first `add` bound `/history/nix` onto `/nix` with the build sandbox on (a microVM allows `pivot_root`), Nix plus `hello`
and `go` took 25 s, and an image update relaunched it in 30 s with the store re-bound at boot and the generation intact.

Proved on a real ic-managed sandbox on rog (2026-12-09, an image built from the checkout swapped in with the checkout's
`ic sandbox dev`): the swap mounted `intentic-nix-<slug>` on `/nix`; Nix plus `hello` and `go` installed in 29 s; an
agent turn and every shell kind had them on PATH; remove, rollback and generations behaved; and a second image swapped
in 33 s found the store and generation untouched, with nothing reinstalled (adding ripgrep then took 2.2 s).

Flathub apps are not offered (tested 2026-12-07, with `org.gnome.Calculator` in throwaway runc containers of
`ghcr.io/intentic/sandbox:stable`). Flatpak installs them under the sandbox's run flags (`SYS_ADMIN`, `SYS_PTRACE`,
Docker's default seccomp profile: `@intentic/sandbox-run`), but bubblewrap cannot start them. Each relaxation only
moved the failure:

| Run flags | What `flatpak run` said |
| --- | --- |
| the sandbox's own | `bwrap: loopback: Failed RTM_NEWADDR: No child processes`, then `error: ldconfig failed, exit status 256` |
| `+ --cap-add=NET_ADMIN` | `bwrap: pivot_root: Operation not permitted` (the seccomp profile) |
| `+ --security-opt seccomp=unconfined` too | `bwrap: cannot open /proc/sys/user/max_user_namespaces: Read-only file system` |
| `--privileged` | runs (`gnome-calculator 51.1`) |

A sandbox is `--privileged` only when a capability needs it (Docker's), which is why Flatpak apps do run in such a
sandbox. Making every sandbox privileged for apps was rejected. What could unblock it without that: `NET_ADMIN`, a
seccomp profile that admits bubblewrap's `pivot_root`, and a writable `/proc/sys/user` (`systempaths=unconfined`,
untested), each a weakening of its own; or running Flathub apps on the host, outside any sandbox container.

### The Intentic flake (2026-12)

nixpkgs lags the provider CLIs by weeks, packages Flutter at its own pace, has no Rust with Android's standard library,
and cannot build Tauri from a plain profile. `nix/` is a flake of Intentic's own for those, in the image at
`/opt/sandbox/nix`:

- **Packages** (`nix/pkgs/`; `packages.<system>.<name>` for `x86_64-linux` and `aarch64-linux`, and
  `pkgs.intentic.<name>` through `overlays.default`):
  - the provider CLIs at the versions the image packs install, each from the pack's own download (`engines.nix`):
    `codex`, `opencode`, `kimi`, `pi`, `translator` (CLIProxyAPI), and the unfree `devin`, `grok-build`, `muse` and
    `cursor-sdk`. A vendor binary is used as it is (autoPatchelf where it links glibc), an npm package runs on nixpkgs'
    Node, with `pi`'s and `cursor-sdk`'s dependencies from a lockfile in `pkgs/npm/<id>/`;
  - `rust`: stable from rust-overlay (pinned by `flake.lock`) with rustfmt, clippy, rust-src and the
    `aarch64-linux-android`, `x86_64-linux-android` and `x86_64-pc-windows-msvc` targets;
  - `flutter`: 3.47.7, built by nixpkgs' own Flutter builder from `pkgs/flutter/3.47.7.json`, which nixpkgs' updater
    (`pkgs/development/compilers/flutter/update`) generated for that version;
  - `android-sdk`: androidenv's composition of what the android overlay block installed (platforms 36 and 37.0,
    build-tools 36.0.0, NDK 29.0.14206865, the emulator) plus API 31's default system image;
  - `tauri`: Tauri 2's Linux build environment (below);
  - `public`: every package whose licence lets anyone pass it on, linked together: what the public cache carries.
- **One pin per version.** `nix/pins.json` holds each engine's version and the hash of each system's download, the
  `pkgs/npm/<id>/` lockfiles pi's and Cursor's version. Each is a site of that engine's or tool's pin
  (`_tools/scripts/engines/engine-pins.mjs` `nixSites`/`nixLockSites`, `tools/tool-pins.mjs`), so
  `_tools/checks/engines-blessed.mjs` and `tool-pins.mjs` fail when the flake and the pack disagree, and
  `bump-engines.mjs` and `bump-tools.mjs` move both together (the hashes from `engines/nix-pins.mjs`, the lockfiles
  relocked by npm).
- **Licences.** Through the overlay a package is built with the workspace's own nixpkgs config, so the unfree engines
  and the Android SDK evaluate only once its `config.nix` has `allowUnfree = true;` (and
  `android_sdk.accept_license = true;`). The flake's own `packages` output accepts nothing for whoever builds it: those
  need `NIXPKGS_ALLOW_UNFREE=1` or `NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1` with `--impure`.
- **The workspace's declaration** takes it as an input: `inputs.intentic.url = "path:/opt/sandbox/nix"`, nixpkgs
  following `intentic/nixpkgs`, and `intentic.overlays.default` applied (`FLAKE` in `bin/environment-nix.mjs`). So
  `environment nix add intentic#codex` (or `intentic.codex`) declares `intentic.codex`. Before every switch,
  `nix flake update intentic` relocks the input to the running image's copy (`bin/environment-nix-intentic.mjs`):
  a sandbox's `flake.lock` follows its image's release, nixpkgs included, which is the nixpkgs the cache was filled
  from. A failed switch puts the lock back. A prototype `flake.nix` nobody edited is replaced with the new one; an
  edited one, or one whose `intentic` input was taken out, is left as it is and never relocked.
- **Variables.** A package that a program finds only through a variable writes it as `NAME=value` lines into the
  profile's `share/intentic-environment/env.d/<package>.env`: the SDK its `ANDROID_HOME`, `ANDROID_SDK_ROOT`,
  `ANDROID_NDK_HOME` and `ANDROID_NDK_ROOT`, Tauri its `GIO_EXTRA_MODULES` and `XDG_DATA_DIRS`. Every shell reads them
  in `bin/environment-nix-path.sh` and every turn through `src/environment/nix/nix-profile-env.ts`, each name set only
  where nothing set it already, so the image's or the owner's own value wins.

**Tauri from a plain profile.** A profile links only the packages it is given, so webkit2gtk's `.pc` file is there but
not the ones it requires (glib's, cairo's, …), and nothing points pkg-config at the profile anyway: the reason the
first trial needed `nix develop`. `intentic.tauri` wraps pkg-config with every `.pc` folder of WebKitGTK 4.1, GTK 3,
libsoup 3, Ayatana's appindicator, librsvg, OpenSSL and what they propagate, collected at build time the way a dev
shell's hooks gather them, then the profile's own `lib/pkgconfig`. Its C compiler is Nix's, so an app links Nix's glibc
and libraries and records where they are: it runs with nothing on a library path, and never mixes them with Debian's.
`nix/scripts/tauri-smoke.sh` is the proof. In a fresh `node:24-trixie-slim` container, with no Debian `-dev` package
and no dev shell, from the profile of the measured install below (`intentic.rust` and `intentic.tauri` beside the
rest), it built a minimal Tauri 2 app with `cargo build` in 150 seconds, crates.io's downloads included, and started it
with no display: every library loaded, and the first complaint was fontconfig's, which finds no `/etc/fonts` in a
slim image (the sandbox image's browser pack brings Debian's).

**The binary cache.** What the sandboxes would otherwise build or fetch from a vendor at their first switch comes from
one place, signed:

- **What it holds**: `public`'s closure, which `.github/workflows/nix-cache.yml` builds for both architectures on every
  push to main that changes `nix/` and pushes with `nix/scripts/push-cache.sh`. Whole closures, since a binary cache
  refuses a path whose references it does not hold, but a sandbox asks cache.nixos.org first (Intentic's cache is
  configured at priority 50, after its 40), so Intentic's serves only what nixpkgs' lacks: 120 of the 661 paths it
  holds for x86_64, 2.0 of 2.8 GB compressed, mostly Flutter's engine artifacts, the Rust toolchain and the engines.
  Store paths are content-addressed, so a release's image finds its paths whichever run pushed them.
- **What it never holds**: the closed engines and the Android SDK, whose licences grant no redistribution. A sandbox
  fetches those from their vendors, or from a cache of the owner's own that no one else reads (measured below as
  "owner": the SDK is 9.9 GiB unpacked and the slowest part of a first switch).
- **Signed**: Nix refuses a substitute that no trusted key signed (`require-sigs`, on by default), so whoever could
  write to the bucket still could not get a path into a sandbox without the signing key, which only CI holds.
- **How a sandbox uses it**: `nix/cache.json` names the cache's public URL and key, and `intenticCacheConf()` in
  `bin/environment-nix-intentic.mjs` turns them into the `extra-substituters` and `extra-trusted-public-keys` lines that
  `nixConf` writes into `/etc/nix/nix.conf` at every boot. Both are empty until the owner makes the cache, and nothing
  changes until then.

Measured on z440 (8 threads, 2026-12-09): a cold `environment nix add` of all thirteen packages in a fresh
`node:24-trixie-slim` container with an empty store volume, the whole of a first switch (Nix's own bootstrap, nixpkgs'
source, every package), with each cache as a local `file://` cache filled by `push-cache.sh` and signed with a key made
there. "Network" is what came over the network, "from the cache" the compressed bytes taken from the local caches,
which a real one would send over the network as well:

| Caches besides cache.nixos.org | Time | Network | From the cache | Store |
| --- | --- | --- | --- | --- |
| none: everything else built here or fetched from its vendor | 33 min 31 s | 6.62 GB | | 25.2 GB |
| the public cache | 24 min 33 s | 4.80 GB | 1.99 GB | 22.7 GB |
| the public cache and the owner's (Android SDK, closed engines) | 11 min 27 s | 1.63 GB | 4.51 GB | 19.2 GB |

The bytes hardly move: what the caches hold is mostly what a vendor would have sent anyway. The time is what goes:
Flutter's tool and the Rust toolchain are no longer built and assembled at the first switch, and with the owner's cache
the Android SDK (about 12 minutes of unpacking Google's archives one after another) is gone too. What is left is
nixpkgs' own paths, from cache.nixos.org. The redistributable packages alone (no SDK, no closed engine) were not
measured apart.

To go live (the owner's; nothing public exists yet):

1. An R2 bucket, `intentic-nix-cache`, readable by anyone through a custom domain (`https://nix-cache.intentic.dev`):
   Nix reads `nix-cache-info`, `<hash>.narinfo` and `nar/…` from it, nothing else.
2. A signing key, made once on a machine of the owner's: `nix key generate-secret --key-name nix-cache.intentic.dev-1`,
   and its public half from `nix key convert-secret-to-public`.
3. In the repository's Actions settings, the secrets `NIX_CACHE_SIGNING_KEY` (the secret key file's contents),
   `R2_NIX_CACHE_ACCESS_KEY_ID` and `R2_NIX_CACHE_SECRET_ACCESS_KEY` (an R2 API token with Object Read & Write on that
   bucket alone), beside the existing `CLOUDFLARE_ACCOUNT_ID`; and the variable `NIX_CACHE_BUCKET=intentic-nix-cache`,
   which turns the workflow on. Run it once by hand (`workflow_dispatch`) to fill the cache.
4. `nix/cache.json`: `url` the custom domain, `publicKey` the key's public half. Sandboxes use the cache from the image
   that carries it.

## App-state snapshots

The apps a person uses in the sandbox keep state that no image rebuild brings back: browser profiles with their
logins, app settings and app data. The daemon snapshots it before every agent turn, so the owner can undo what a turn
did to it (`app-state/`, 2026-12-07). The `app-state` command ([bin/app-state](bin/app-state)) and the editor call the
same routes (`/app-state/list`, `/app-state/take`, `/app-state/restore`, in sandbox-contract's
`contracts/app-state.contract.ts`).

```sh
app-state list                                   # the kept snapshots, newest first
app-state take --note "before the import"        # one now, beside the automatic ones
app-state restore <id> --only browser --dry-run  # what a restore would change, and what holds it up
```

- What is taken ([app-state-roots.ts](src/app-state/app-state-roots.ts)): `browser`, every folder under
  `/work/.intentic/local/browser/` where Chromium wrote `Local State` (the accounts' profiles, `_own` and
  `_on-screen-<browser>`), and `config`, `data` and `flatpak`, which are `~/.config`, `~/.local/share` and
  `~/.var/app`. Left out at any depth: the folders an app rebuilds (Chromium's `Cache`, `Code Cache`, `GPUCache`,
  `CacheStorage`, crash dumps, downloaded models) and Chromium's `Singleton*` locks. Left out at the top: the daemon's
  own stores beside the profiles (`_history`, `_bookmarks`, passkeys, recordings) and the agent tools' folders in home.
  On this sandbox the browser root held 2.0 GB in 54k files, and a snapshot takes 43 MB in 1.7k of them.
- When: before every turn, started with its preflight and awaited at the preflight's end (`stream-agent.ts`
  `preflight`, clock stage `app-state`) for at most 20 s (`TURN_WAIT_MS`), after which the turn starts anyway. Also
  hourly, by the `app-state-snapshot` chore, and before every restore. Every turn is covered, not only those given
  the browser or the desktop, since any shell can delete `~/.config`. Turns that start together share one capture. Below 1 GB free on the history volume
  none is taken, and `app-state list` shows why as `lastFailure`. Only the daemon holding the container's claim
  (`system/boot/container-owner.ts`) writes the store. A guest, or a daemon an agent started, lists it and refuses the
  rest, so it does not clear the owner's capture in progress or prunes by a clock of its own.
- How ([snapshot-store.ts](src/app-state/snapshot-store.ts)): each snapshot is a manifest,
  `/history/app-state/snapshots/<id>/manifest.json`, that names a copy in `/history/app-state/objects/` for every file it
  holds. It is built in `incoming/` and moved into place once finished. A file whose size, mtime, mode and owner match
  the previous snapshot's is named by the copy that one names, so a snapshot costs the files that changed plus its
  manifest, and a live state equal to the newest snapshot writes nothing. A snapshot retention lets go takes along the
  copies no other one names, once the turn that waited for the capture has started. A changed file is copied, never
  linked to the live file, since apps rewrite their databases in place. The copy asks for a reflink
  (`COPYFILE_FICLONE`) and falls back to a plain copy, and a file that moved while it was copied is copied again.
  Snapshots taken before 2026-12-22 hold a whole tree each, hard-linked from one to the next, and stay readable until
  retention lets them go.
- Which stay ([retention.ts](src/app-state/retention.ts)): the 10 newest, the newest of each hour for a day and of
  each day for a week, all under 2 GiB counted once per copy, the oldest going first past it. The newest always stays.
- Restore ([restore-plan.ts](src/app-state/restore-plan.ts)): each chosen root is made entry for entry what the
  snapshot holds, by the same rule that calls a file unchanged. What a snapshot leaves out a restore leaves alone, so
  caches stay. It is refused while any process in the container holds a file, or its working directory, under a root it
  would rewrite, read from `/proc` ([open-files.ts](src/app-state/open-files.ts)): close the browser or the app first.
  `--dry-run` answers the changes and the holders. A restore first snapshots the state it replaces (trigger
  `restore`), so restoring that one undoes it. Each file is copied beside its target and renamed over it, so an app
  does not open half a file.
- `app-state/` stays behind when an environment bundle moves the sandbox (`HISTORY_FILES_WITHOUT_DOCUMENT`), as the
  browser profiles it copies do. The home roots live in the container's own layer and are gone after a recreate, but
  their snapshots on `/history` are not, so a restore brings them back.

Why file-level snapshots, measured on 2026-12-07 on this sandbox (WSL2, Docker volumes on ext4):
`/proc/filesystems` lists ext2, ext3, ext4, xfs, vfat, squashfs, iso9660, udf and fuseblk, and no btrfs. `/work`,
`/history` and `/var/lib/docker` are ext4 bind mounts of Docker volumes on one disk, and home is the container's
overlay. `cp --reflink=always` fails with "Operation not supported" inside the workspace volume and from it to the
history volume. A sandbox has no block device and no privilege for a filesystem or LVM snapshot, which leaves
snapshots made of files. Until 2026-12-22 each one was a tree of its own, hard-linked to the one before it: a turn that
changed 1 to 85 files made about 1,100 folders and 6,800 links, and deleted as many for the snapshot retention let go,
which held turns up for 3 to 8 s. Intentic OS puts the same volumes on XFS, where the copy of a
changed file can be a reflink ([os.md](../../docs/architecture/os.md#undoing-an-agents-changes-to-apps)), not measured
yet.

| Run (with the daemon's own code) | Files | Written | Time |
| --- | --- | --- | --- |
| Test profile, Chromium 1248 after 9 pages: first snapshot | 168 | 1.9 MB | 185 ms |
| The same, nothing changed (what a turn costs) | 168 | 0 | 10 and 12 ms |
| The same, after 3 more pages | n/a | 2.9 MB | 73 ms |
| Restore after deleting `Default/` and overwriting `Local State` (211 entries put back, 4 unchanged) | n/a | n/a | 87 ms, dry run 6 ms |
| This sandbox's browser root (9 profiles), first snapshot, page cache dropped | 1,689 | 43.2 MB | 854 ms |
| The same, nothing changed | 1,689 | 0 | 37, 83 and 121 ms |
| Open-file scan of `/proc` (114 processes, 1,153 paths) | n/a | n/a | 4 ms |

After that restore the profile's `History` database passed `pragma integrity_check` with its 11 URLs, and Chromium
opened the profile and loaded a page on it. A profile in use gains little from sharing: after three page loads the
snapshot wrote 2.9 MB, against 1.9 MB for the whole profile before them, because Chromium rewrites most of its
databases each session. Sharing pays for the profiles nobody used since the last snapshot and for turns that change
nothing.

## Tool output

New MCP text is cleaned before entering model history, using
[output-cleaners](../output-cleaners/README.md). Claude composes masking, cleaning and outside-content
wrapping in its PostToolUse callback. Other runtimes use the MCP door; browser and device bridges use
the same rule. Claude's bridges defer cleaning to its callback so a result is measured once, except a
result over 48,000 characters (`MCP_RESULT_CHARS`): the CLI saves such a result to a file of its own
before any hook runs, so the bridge cuts it and the callback leaves a cut result alone.
Earlier history is never rewritten. The `outputCleaners` off switch and the output holdout (`OUTPUT_HOLDOUT`) apply,
and the Savings view reads the `mcp` stage from the existing filter ledger. No arm and no cleaner set,
`off` included, hands over more than 48,000 characters of one result's text: past that, its head and
tail are kept with the `retrieve-output` command for the whole. A turn whose profile lowers the CLI's
`MAX_MCP_OUTPUT_TOKENS` for a small window gets a ceiling of 1.92 characters per token of it instead
(9,436 for a lean turn on 32,768 tokens; `profile-loop.ts turnResultCharsOf`), which its bridge and
`wait` cut to.

Text above 16,384 characters gets deduplication and a head/tail cap. Snapshots use a higher
49,152-character trigger, preserve refs at both ends and point to `browser_find` for omitted nodes.
Each shortened result names its original under `/history/logs/raw-output/` with a `retrieve-output`
command. The normal raw-output retention applies (`retention.rawOutputKeepDays`, 14 days by default). Images, non-text blocks, Bash and the structural
`ui`, `watch`, `code` and secrets servers bypass this pass. Extension endpoints that forward their
own HTTP transport are passed through; their stream is not rewritten. Direct external MCP URLs in
other runtimes also bypass the daemon door. Claude’s callback still covers these tools.

Subagent `wait` bounds each child's report separately at 12,000 characters, with a file handle for the
full report, and all of them together so the whole answer stays under 48,000 characters (or the turn's
smaller ceiling, above): the room the
other fields leave is shared among the reports, the short ones kept whole
(`agent/subagents/waiting/report-bound.ts`). Its status, verification, landing and result fields stay
structured and are never cut; an answer too long even without its reports keeps its short fields and
names the rest, and the file holding the whole answer, in `cut`. It accepts Claude's `agentId` as well as the spawning call's id. A helper resumed with `SendMessage` runs
again under the same record, so `wait` blocks until the resumed run ends and returns its report. Explicit `targets` may mix
child ids and background command ids; the answer includes children in `agents` and commands in `jobs`, returning early
for trouble. Waits shorter than five seconds are clamped to five seconds. On one command, `until` may be a regular
expression: the wait returns `matched` at the first complete line of its output that matches (colours removed, `(?i)` to
ignore case), read from the output's start or just past the line the last pattern wait matched (`agent/subagents/waiting/output-lines.ts`). A
timeout answers `progress`, a few lines per target on what moved since the last answer about it: a command's new lines
and bytes, last lines and silence; a child's tool calls since, last words, what holds it, the files it changed, and
whether its own command holds the quiet lane, waits for it or is held at its gate (`subagents/waiting/wait-progress.ts`). A question or pause a wait already handed over is not handed over again by a
named wait either: it parks until the child moves on (2026-11-19). This bound also applies when general output
cleaning is off. Device shell collection
keeps its existing limits; only the model-facing copy is cleaned in the daemon.

After a restart or allowance hand-off, continuation notes name in-process helpers that ended with the previous turn
and point to retained `.claude/worktrees/agent-*` edits, saved helper cards and output records. A container restart ends
background jobs and dev servers; a daemon-only restart can preserve kept jobs and terminal sessions. Container recreation
also clears `/tmp`, including scripts and screenshots. Keep evidence in `/work/.intentic/records/artifacts/`.

Plan approval carries optional execution instructions in the same decision. Claude receives them with the
`ExitPlanMode` result; emulated planning runtimes receive them in the execution prompt, and restored plan cards carry
them into the resumed turn. Rejection feedback still requests another plan.

Hand-off summaries skip the provider whose allowance ended the preceding turn. A failed summary's notice includes
the failure reason. The automatic Low model preset excludes explicitly slow models; written model pins keep their order.
A failed child's alternatives prefer its own model, then its capability tier. Merge refusals name the recorded conflict
cause for the affected paths.

The page checker ignores the browser's harmless ResizeObserver delivery warning while retaining application errors.
When a turn ends, open tool calls, including nested helper calls, become `interrupted`; restart recovery does the same
for cards recovered from the run log.

Cold Claude Code follow-ups can resume a trimmed session copy under the cold-trim experiment (`EXPERIMENTS.coldTrim`); both eligible arms
are measured on opening prompt size and failed calls. The cache clock includes keep-warm refreshes, and after a
daemon restart it is read back off the session file and the usage ledger; unknown clocks leave sessions whole.

New conversation checkouts reserve room on the history filesystem before any repository is written, promised in the
one ledger every disk job promises in (`system/resources/storage/disk-room/disk-ledger.ts`), offload trees included. On a runner
whose host keeps a reserve the reserve alone decides (above, `disk-room/disk-room.ts`); everywhere else the free-space
floor is 2% of that volume, clamped to 5–20 GiB; the estimated checkout must leave that floor free. Free space is what
the daemon's own writes can take, so a root daemon counts the filesystem's reserved blocks. The floor is said once per
conversation: its next try checks out past it (Send anyway), though never past a checkout the disk cannot hold at all;
a critically full volume under 5% free refuses checkouts until space returns. A reading with room again resets the warning.
On Windows-hosted engines (2026-11-22), `readHistorySpace` also reads the optional, 30-minute host disk hint at
`/run/intentic/host/disk-$HOST_ENGINE.json` (or `INTENTIC_HOST_DISK_DIR`), caps free space by the backing VHDX's room
to grow on its Windows drive, and names that drive in checkout and disk-pressure warnings. No hint means statfs alone,
as before; so does a runner whose host keeps a fresh reserve, whose drive its host watches (`disk-room/disk-room.ts`
`driveKeptByHost`). Existing checkouts and workspace conversations keep running. Storage reports current history space and each live repository's tracked
blob sizes at HEAD, cached per repository and commit, so a large repository's cost is visible before another copy.
A Cargo repository (a `Cargo.toml` at its top or one folder below) is priced at what its checkouts grow to as well
(`conversations/worktrees/build-outputs/build-output-estimate.ts`, 2026-11-03): main's own build output, measured in the background
and kept six hours, or 8 GiB, the median shinobi's checkouts reached, until main has a measured one. Its tracked files
were about 0.3 GB of a checkout that went on to hold 8-23 GB of `target/`. A measured main target counts up to
`BUILD_OUTPUT_PRICE_CAP` (24 GiB, 2026-11-12): main's piles up every build it ran (93 GB on shinobi), one checkout's
does not.
A runner's mirror is priced by its files alone (`composition-space.ts`, `buildsHere`): its builds run on the runner,
whose own daemon prices its checkout, build output included, against its own disk when the turn opens there. Memory
is the same: a runner turn's room is admitted by the runner's budget, never this sandbox's.
Storage calls what agents' tools keep in `.intentic/local/cache/<tool>/` (Python environments, model weights,
downloads) tool caches (`toolCaches`, 2026-11-12), one item per tool folder, cleaned only after the owner reads the cost
and never while a running program stands in or names it; the daemon's own folders there (fileq's shadows,
thumbnails, speech models, extension caches: `DAEMON_CACHES` in `storage-catalog.ts`) stay its indexes. The Python pack
points uv, pip, Hugging Face, torch and CUDA's caches into that folder, one per kind, so venvs there hardlink one copy
of each wheel instead of copying it (`image-packs/python.Dockerfile`).
Storage lists the reference shelf as its own category, `references` (2026-12-13: 45 GB of clones on the intentic
sandbox, 37 GB of it full git histories, had read as the owner's workspace), one item per clone; its Clean turns each
full clone blobless in place (`system/resources/storage/reference-shelf/reference-clones.ts`: `repack --filter=blob:none`, the pack
marked as the remote's, current files' contents kept), and leaves whole any clone whose remote may lack something it
holds. The agents' Docker (`docker`) is measured by its engine while the scan walks (`capabilities/handlers/docker-storage.ts`),
since a local device keeps its data root on a mount no walk reaches; its Clean, which the owner confirms, prunes
stopped containers and unused images a day old, every volume no container mounts and all unused build cache, and
only while the engine is the one this daemon started.
Storage lists build output inside checkouts as its own category, `buildOutputs`, carved out of the protected
checkouts by the folders the sweep would remove; its Clean hands the press to the build-output reaper, which takes only
checkouts whose conversation has nothing running, and the checkouts themselves stay protected.
Every conversation directory is listed too (2026-11-03, `system/resources/storage/checkout-usage.ts`): the scan sums
each `worktrees/<id>`, its build output and `overlays/<id>` (`StorageScan.checkouts`), and the report joins those sizes
with where each conversation stands now (`conversations/registry/checkout-standing.ts`: working, idle, held, landed,
archived, or a leftover no conversation owns) and what may be done with it by the daemon's own rules.
`system.pressCheckout` does one of three: `cleanBuildOutput` (the reaper, for that conversation at any age),
`release` (the held-checkout reclaim at any age: work committed onto its branch, checkout and overlay removed, the next
turn brings them back; refused while anything runs or a watch, queued message or unsent draft needs the checkout) or
`trash` (a leftover into the trash now, rather than after the orphan pass's day; never while the registry cannot
answer, nor ten minutes after anything in it changed). A refusal answers `CONFLICT` with the reason. On 11-03 one
sandbox's 95 checkouts held 427 GB and the card could say only "checkouts" and its eight biggest folders.

## Commands

```sh
pnpm --filter @intentic/sandbox test         # unit and integration suites
pnpm --filter @intentic/sandbox test github.conformance.integration
pnpm e2e:capabilities                       # opt-in live capability contracts
pnpm dev:sandbox                             # repo root: watch loop that rebuilds or restarts a dev sandbox
sh _sandbox/sandbox/scripts/dev-restart.sh   # recompile and restart the daemon inside a dev container
```

Capability [conformance tests](src/capabilities/conformance/README.md) run the same scenarios against local vendor fakes on every push and dedicated accounts nightly. The separate `INTENTIC_E2E_CAPABILITIES` switch keeps the general nightly `e2e` sweep from running them twice. Missing live credentials stand down with their names in the test title.

Runtime capability conformance ([`runtime-capabilities-wire.e2e.test.ts`](src/e2e/runtime-capabilities-wire.e2e.test.ts), in the `e2e:providers` tier) holds each runtime's `AgentCapabilities` record to what its real CLI does against `@intentic/fake-model`:

- One scenario per axis ([`capability-scenarios.testing.ts`](src/e2e/runtime-conformance/capability-scenarios.testing.ts)) runs for every row of the runtime table ([`runtimes.testing.ts`](src/e2e/runtime-conformance/runtimes.testing.ts)). Each scenario expects what that row's record claims. A claim made must hold. A claim not made must not be offered, or must degrade as `limitationsOf` says.
- Four invariants run for every row too: a plain turn, exact usage, an interrupt, and the stall watchdog.
- A claim a row is known to break is listed in that row's `mismatches`. It runs as `test.failing` with the note in its title, so it fails once fixed.
- A runtime with no driver (a vendor-cloud loop such as Cursor's) and an axis no scenario checks are listed as skipped, with the reason.
- A new axis does not compile until it has a scenario or an `uncovered` reason. A new runtime does not compile until it has a row.
- A driver ([`drivers/`](src/e2e/runtime-conformance/drivers)) runs one turn on the runtime's real adapter and CLI. It also names the tools the scenarios script.

Run one row with `INTENTIC_E2E_PROVIDERS=1 bun test src/e2e/runtime-capabilities-wire.e2e.test.ts -t codex`.

`dev-restart.sh` runs the compiled daemon's state planner inside the running container before it restarts it, and
refuses when that cannot load: only compiled code is mounted, never `node_modules`, so a package the image lacks
crashes every start of the one container there is, and needs `pnpm rebuild:sandbox <slug>` instead.

A dev container also gets the whole checkout, read-only, at `/opt/sandbox/dev-checkout` (`scripts/dev-mounts.mjs`).
Before the daemon starts, `docker-entrypoint.sh` runs the checkout's `scripts/dev-heal-manifests.mjs`, and
`dev-restart.sh` runs it before its load check. It lays each baked package's resolution fields (`type`, `main`,
`exports`, `imports`) from the checkout over the image's manifest, and lays in a workspace package the image was built
without (its dist, plus `node_modules` pointing at pnpm's hoisted store). So a new export subpath or a new workspace
package no longer crashes the wake after a sleep. A dependency the image never installed still needs an image. When the
keeper is about to put the sandbox to sleep, `ic sandbox sleep --idle` asks `scripts/dev-before-sleep.mjs <slug>`
first. That script compares the daemon's production closure in the checkout's lockfile with the image's deploy
lockfile (`scripts/dev-image-drift.mjs`). If they differ, it starts `pnpm rebuild:sandbox` detached, into the log the
Sandbox page's rebuild reads, and keeps the sandbox awake until the rebuild ends. It tries once per drift, so a failing
build does not run on every sweep. `--dry-run` prints the verdict without starting anything.
(2026-10-18: rebuilding on every sleep was rejected. Most drift was a manifest the start can heal in milliseconds, and
a sleep is not the only way a container restarts.)
