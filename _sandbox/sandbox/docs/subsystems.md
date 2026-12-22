# Subsystems

How the daemon's parts are built, started and connected: one composition root, a phased boot, a contract-first HTTP surface and in-process seams between subsystems.

```mermaid
flowchart LR
    msg["Message<br/>editor · automation · loop"] --> admit["turn-admission<br/>one at a time"]
    admit --> plan["turn-plan<br/>adapter · placement"]
    plan --> run(["runtime adapter<br/>main tree · worktree · runner"])
    run -->|"frames"| feed["transcript<br/>/agent stream"]
    run --> settle["settle<br/>land rules · proof"]
    settle --> land["land<br/>patch into /work"]
    land --> reconcile["reconcile-deps<br/>install if a manifest moved"]
    settle -->|"domain events"| react["push · chores · history"]
```

## Composition

`createServices` in [src/composition.ts](../src/composition.ts) builds `Services` once from the config. `Services` is
the sum of slices each subsystem declares beside its own code (`auth/auth-slice.ts`, `conversations/conversations-slice.ts`,
`runtimes/claude/claude-provider.ts`, …), and each slice file also holds the slice's builder, which takes what it reads
as a typed argument, so a new member of a slice is written in its slice file alone, and a dependency a builder gains but
is not handed fails to compile.

The slices come in two kinds. The core (workspace, auth, conversations, processes, deps, capabilities, secrets, broker,
extensions, sessions, providers and the bridged members below) is built by hand in composition, in the order its
dependencies ask for, since secrets needs the capabilities' vault, the broker needs the secrets' credential gate, and a
session's purge reaches both. A leaf slice reads only that core, plus the finished `Services` through `whole` once
composing has returned, so no leaf builds from another and their order is not significant. A leaf declares itself in
its own folder as `export const gitSlice = defineSlice<GitSlice>({ build, stop? })` ([src/seams/slice.ts](../src/seams/slice.ts)),
its `build` taking `Pick<CompositionCore, …>` of what it reads, and `scripts/write-indexes.mjs` lists it in the
generated [src/bootstrap/slices/slice-registry.ts](../src/bootstrap/slices/slice-registry.ts): `LeafMembers`, which
`Services` extends, `buildLeafSlices`, which composition calls once with the core and which throws on a member two
slices (or a slice and the core) both build, and `leafTeardown`, the leaves' stops inside `servicesTeardown`. The leaves
are links, webext, phones, runners, hosts, needs, the loops half of loops, git, org (the org policy), share, approvals,
wallet (its ledger), safety (its log), rules (their firings) and history. A slice that reads a member of another leaf, or
of anything composition builds after the core, stays hand-wired. A member whose code would close an import cycle if its slice's builder imported it (`daemon-boundaries`) is
built in composition instead: the builder returns `Omit<Slice, …>` over an exported union of those names, and
composition's `createBridgedMembers` returns the `Pick` of the same union.

Nothing is filled in after construction but one binding: `whole`, the finished `Services`, read per call by the few
services whose work reaches most of the daemon (a turn, the provider catalogs and readiness,
the safety judge, filing a browser account, recomposing the environment, a host's reach). None of them is called before
`createServices` returns. `runnerParent` is the one holder left, filled when runner mode enrolls after the boot gate.
A module takes `Pick<Services, …>` of the seams it uses, so its dependencies are visible in its signature.
`wireReactions` in the same file subscribes the reacting subsystems to the domain events.

## Boot

[src/main.ts](../src/main.ts) runs the phases in [src/bootstrap/](../src/bootstrap): the netd door first, so
`/health` and `/events` answer at once; then the boot chain (`boot-chain.ts`) while data routes wait behind the
readiness gate; then workspace apps, sweeps, restores, schedulers, resumes, version watches and change reactions.
Every subsystem registers its own teardown in one `DisposableStore`, so shutdown enumerates nothing. Shutdown stops
them newest first, so the netd door and the phases built last stop before the services they read, and it waits for
the asynchronous stops for at most 10 s (`system/boot/restarts/daemon-stop.ts`), well inside the 25 s netd allows. A phase past
the gate that throws is logged by name and the phases after it still start; a boot step with a `failure` sentence reads
`failed` on `/health` and `/events` while the chain goes on. When netd's control link drops unasked, the daemon exits
75 so netd starts Node again rather than ending the container.

## HTTP

Routes are declared in `@intentic/sandbox-contract`, each with a policy (auth floor, stream, boot gating).
[src/app.ts](../src/app.ts) wraps every request in order: security headers, compression, request timing, the boot gate, CORS,
then authentication (the owner's session, the grant table, the role floor). A raw route's handler lives in its unit's
`*.routes.ts`, in a table exported as `export const name = defineRawRoutes(…)` (`http/raw-route-server.ts`), keyed by
its `RAW_ROUTES` declaration. `scripts/write-indexes.mjs` merges every table into the generated `src/app-raw-routes.ts`,
which fails to compile when a declared route has no handler, and `app.ts` registers them in declaration order, so the
contract alone decides which of two overlapping routes answers and none exists without a policy. The oRPC handler for
[src/router.ts](../src/router.ts) answers everything else.

## Seams

Subsystems that react to each other never import each other:

- `seams/domain-events.ts` carries `workspace`, `run.settled`, `turn.awaiting`, `turn.finished`, `tree.changed` and
  `phone.reported`. Publishers name the event; `wireReactions` sends them to chore automations, the automations that
  listen to phones, push notifications, history snapshots and the conversation queue. `landing.described` (a land's commit message stopped being written) and
  `conversations.forgotten` (conversations discarded or purged) are what a step a person promised for later waits on:
  a commit queued on its message, or on the land itself (`git/ops/queued-commits.ts`; `landing.describing` tells it a
  message is about to be written), and a conflict fix queued on a turn
  (`conversations/land/settle/queued-fixes.ts`), which the sandbox keeps and fires itself, whoever is looking.
  `tree.written` says a land's patches are in the main tree before its records are kept, and a Changes list somebody
  read in the last minute starts its scan on it (`git/review/coalesced-scan.ts`), so the read that follows the land's
  announcement joins a scan already under way.
- `seams/runtime-feed.ts` announces tmux sessions, panels, browsers and child turns to `system/runtime-watch.ts`,
  which pushes them over `/events` beside the file watcher and the git ref watcher.
- `seams/turn-starter.ts` is how automations, loops, approvals, CI fixes, subagents and runners start or drive a turn;
  composition binds `agent/run/turn/turn-doors.ts` to `streamAgent` and hands it to the conversations slice as `turns`.
  `seams/wake-delivery.ts` is the one door over it for words nobody at the composer typed.
- `seams/turn-engine.ts` is the rest of what the fleet asks of the engine: a land's subject from the role model, and
  the children and watches a conversation leaving ends. Composition fills it as `turnEngine`, so `conversations/`
  imports nothing of `agent/`; the engine imports the fleet, never the other way.
- Below both sit what each of them only reads: the journals and the prompt record (`store/journals/`), the failure and
  role-answer sentences (`engines/`), and the transcript vocabulary a stored prompt is parsed with
  (`sessions/vocabulary/`, which `agent/prompt/turn-preamble.ts` builds the other half of). The extension inventory
  (`capabilities/extension-inventory/`) sits in capabilities, since its contribution registry is built from it.
- `seams/environment-sources.ts` is where the environment overlay's contributed fragments come from (a capability's
  handler, an extension's checkout, a connected provider's packs); composition fills it from
  `extensions/fragment-sources.ts` and `agent/providers/provider-packs.ts`, which sit above `environment/`.

## Who spoke a row

A turn's words carry who spoke them (`TurnSpeaker`, `seams/turn-speaker.ts`) and, when the sandbox or the editor
composed them, the errand they are (`TurnErrand`, contract `schemas/speaker.ts`): a push or CI fix attempt and its
nudge, a land conflict. Both ride the turn input, the conversation's queue and a live steer onto the transcript row, so
no reader shows the sandbox's words as the owner's. A wake (`seams/wake-delivery.ts`) is the sandbox's by
construction. Over HTTP a client may name only `land-conflict`, so a CI fix agent's brief and nudge, which the pipelines
extension writes (`extensions/problems/`), and rows written before rows named an errand, are read by the prompt's opening
paragraph (`errandOfRow`, contract `events/errands.ts`), which is why every opening stays byte-identical.

## A turn's close

Every conversation turn ends through one ordered pipeline, `placedTurn` (`agent/run/placement/turn-placement.ts`),
whose steps are named in `agent/run/placement/turn-close.ts`:

1. **Hush.** The body has ended, so its steering closes: a person's words or a wake that fires from here wait in the
   conversation's queue for the next turn, rather than going into a queue no model reads.
2. **Judge jobs**, once per run, however the turn ended (`agent/tools/jobs/job-fates.ts`). A job the agent kept for
   the person with the `keep` tool, or one on a port the conversation already handed over, keeps running for them. A
   server the turn reached and nobody kept is stopped with it, and so is a job sitting at a prompt
   (`agent/tools/jobs/input-wait.ts`: blocked reading its terminal with nothing moving), since no agent is left to
   answer it; anything else is awaited. A call reaches a server by what it was given: its target, or the input of a call
   that has none (Playwright code that goes to the page), and a port an earlier turn of the conversation reached counts
   too. The closing reply's words decide nothing. (2026-10-04: awaiting such a job armed a six-hour watch that held the
   land behind a question nobody would answer.) A job the CLI says it stopped mid-turn (the call's background time
   limit, memory running short) was ended for real as the stop arrived (`endJobTheCliStopped`), since the CLI's own
   stop only signals `tmux-run`, which outlives it.
3. **Arm wakes.** Each awaited job, and each finished one whose exit the model never read, is handed to a watch
   (`background-adoption.ts`). Whether the conversation now runs again by itself is read from what it holds:
   `awaitingWake` (`conversations/actor/conversation-state.ts`: an armed watch, or the sandbox's or an agent's words
   waiting in a queue nothing holds). Status, `fixStance` and the card read that one reading
   (`AgentSummary.awaitingWake`); nothing predicts it from job records.
4. **Land**, a clean turn only (`turn-landing.ts`). Nothing lands while the conversation awaits a wake, since the wake
   is the turn that finishes the work; the skipped land is kept (`conversations/land/wake-held.ts`), and when that wake
   is disarmed without firing (a person stops the job or the watch), it runs after all, deciding as the close would
   have and landing as a press does (`conversations/land/wake-held-land.ts`). Otherwise the rules decide, and it lands
   under the lease. Every land, whichever door it goes through, leaves out the files the repository marks
   `merge=derived` and then runs the repository's own fixers (`_tools/scripts/verify/fixers.mjs` where it ships them)
   in the tree it wrote into, on what landed, so a derived file is always the one that tree's sources make
   (`conversations/land/rederive.ts`): the writers of tracked files under the repo lock, which a commit there waits for,
   then those of ignored files (main's dist) with the lock released, which nothing waits for. What a land asks of each
   repo's checkout (its lockfile, its captured tip) is read for several repos at once and before any repo's lock is
   taken; the locks cover planning and writing. With the owner's version rule standing, the land's claim is then committed
   (`conversations/land/version-landed.ts`), the one place any land (a turn's, by hand, a conflict's re-land, a fix
   agent's) becomes a commit: a subject that narrates instead of describing a change is replaced there by one built
   from the claimed paths (`committableSubject`), whichever path drafted or stored it.
5. **Settle.** The placement's books, then the conversation's actor.
6. **Publish, once.** The placement announces how the turn ended (`PlacedTurnEnding`: failed, stopped, awaiting a wake, or
   finished); a worktree turn's is the workspace `turn.settled` event. One that leaves its work held on the branch
   (`ready`) has the land's commit message written then (`conversations/land/message/draft-ahead.ts`), one ask per change. The
   land takes that message, or joins the ask, only where what it put in the tree is the change the message was written
   from; anything else is described at the land (`conversations/land/message/landed-subject.ts`).

After all of it the run registry announces `run.settled` (`agent/run/turn/turn-runs.ts`). Its listeners are independent
of each other: none reads what another writes, each reads the conversation as the settle left it, and none may be moved
into the pipeline's order by subscribing earlier. They are, in subscription order:

| Listener | Where | What it does |
| --- | --- | --- |
| taint | `composition.ts` | drops the turn's outside-content taint |
| drain | `composition.ts` (`wireReactions`) | lets out what waited in the conversation's queue |
| work signal | `workload/work-signal.ts` (started in `main.ts`) | rewrites how many turns a restart would cut, for the host's keeper |
| invariants | `bootstrap/boot-sweeps.ts` | runs the `turn-settled` self-checks |
| reaper | `system/boot/reaper.ts` (wired in `composition.ts`, started in `bootstrap/boot-sweeps.ts`) | frees what a stopped owner held |
| needs | `needs/needs.ts` (wired in `needs/needs-slice.ts`) | continues a conversation whose need was met while its turn ran |
| child report | `bootstrap/boot-schedulers.ts` | tells a spawned child's parent it settled |
| keep-warm | `bootstrap/boot-schedulers.ts` | arms a prompt-cache hold after a person's turn whose work has not landed, or after any turn that something will wake by itself: its spawned subagents at work, or a watch whose deadline the hold can reach; a land ends a hold nobody pressed for, except one for such a wake |
| main's fix agent | `bootstrap/boot-schedulers.ts` | hands a failing main to the owner when its fix agent's turn ends without a fix |

A listener takes the `run.settled` event and decides for itself; one that needs an order against the close belongs in
the pipeline instead.

## Asking a person

Every card a turn can park on is one list, `PARK_KINDS` in the contract, read by the conversation's parked state, the
push and the silence judge. A gate that asks from outside the turn (a payment, a credential, a new sandbox, a command on
the owner's machine) asks through `askPerson` (`guard/ask-person.ts`), one order of steps for all of them
([guardrails.md](../../../docs/architecture/guardrails.md), "Asking a person"); each gate keeps only what it judges and its
wording. What it asks is a need (`needs/queued/queued-need.ts`), drawn as the gate's card, so it outlives the call, the turn
and a restart, and its answer wakes the conversation where no call was holding for it
([needs.md](../../../docs/architecture/needs.md), "A call a gate asks about"). A card a turn does park on goes up through
`raiseRequest` (`guard/card-offers.ts`, seams from `cardDeps`), which announces `turn.awaiting` and answers `approved`,
`declined` or `unanswered`. No clock ends it: `unanswered` means its turn was stopped or is over.

Nobody is told a card waits until the card registry says it does: what answers a card on its own (the owner away, a
conversation's "allow everything") is asked as the card is raised, and the push announcing it waits for that answer
(`conversations/actor/parked-cards.ts` `waitsOnPerson`, read by `push/awaiting-detail.ts` by the card's request id, which
`turn.awaiting` carries). A card that settles while its push is still on its way is replaced once that push lands
(`push/push.ts` `withdraw`), never left on a lock screen.

## Peers

`peers/` gives every outside party one door shape: a short-lived pairing, a durable enrollment token, a socket and an
MCP bridge. The owner's computers (`hosts/`), the browser extension (`webext/`), the owner's phones (`phones/`) and
runners (`runners/`) are its four users; a bearer route admits one through `bearerPeer`. The phone door is the one that
speaks plain JSON-RPC rather than oRPC frames (`phones/json-rpc-link.ts`, behind the same typed client), and the one
whose peer can be woken: a tool call to a phone holding no socket pushes it awake through the platform's relay
(`phones/phone-wake.ts`) and waits for it to dial in. A computer's record also holds its access to this sandbox's files,
when it has any (`hosts/enrollment/install-records.ts`); the token that opens them is looked up on the same records, and a store that cannot
be read answers as it does at the doors: unavailable, never unauthorized.

## Shared primitives

Reach for these before writing a new one: `store/plain-files/keyed-entries.ts` (a ledger keyed by one field, and a counted boot
resume), `resumeCapped` (`loops/loop-runner.ts`), `serialLock`/`keyedLock` (`@intentic/base/async`),
`http/cli-answer.ts` (what a CLI route answers), `exchangeWithPlatform` (`system/platform-client.ts`, every call to the
platform) and `restoreTunnels` (`tunnel/tunnel-links.ts`, boot restore of VPNs and network disks). Session names and
their prefixes (`panelSession`, `panelKeyOf`, `agentSessionName`) come from `@intentic/sandbox-contract/session-names`,
never a spelled prefix: the browser derives the same names.

## Invariants

Each subsystem keeps its self-checks in an `invariant.ts`, registered in `invariants/register.ts`. Checks run at
`boot`, after a turn settles, and on a standing sweep. A violation is logged; it never throws into the daemon.
