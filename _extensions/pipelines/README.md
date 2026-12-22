# pipelines

The Pipelines rail view and the fix agents it starts by itself: CI runs from the workspace repositories' GitHub and GitLab remotes on one board, a failing main line with the one fix agent this extension puts on it, any other failing branch with the agent it starts for it, and rerun, cancel and fix actions.

```mermaid
flowchart LR
    vendor["GitHub · GitLab CI"] -->|"webhooks · poller"| daemon["Daemon CI ingestion<br/>forge clients · feed"]
    daemon -->|"ci events"| backend["pipelines backend<br/>main's fix agent · branch fixes · board"]
    backend -->|"forge reads · POST /agent"| daemon
    ext(["pipelines<br/>browser"]) -->|"runs · jobs · verdict · forget · fix"| backend
    ext -->|"rerun · cancel · dispatch"| daemon
    daemon -->|"turns"| agent["Fix conversation"]
    ext --> badge["Rail badge<br/>what CI owes you"]
```

- Two halves. The views run in the browser, compiled into the editor app as a builtin. The backend (`src/server`,
  `dist/server.js` in the image) runs in the daemon's extension host, since 2026-11-26: main's one fix agent and the
  board's own reads and presses, which were the daemon's `ci/` until then, and since 2026-12-21 the fix agent a failing
  branch gets without a press. CI ingestion stays the daemon's (its webhook
  door, poller, forge clients, runs cache and CI feed, docs/architecture/core-and-extensions.md), and the backend builds
  on it: it hears each run that finished and each job that failed on its event stream (`permissions.events: ["ci"]`)
  and, since 2026-12-09, the owner's computers come and go (`devices`), reads the forges through the daemon's CI routes
  (failed steps, passed jobs, a job's whole log, annotations, a run, the workflow file a run ran, re-run its failed
  jobs), and puts its fix agents on failures through `api.problems` (extension API 2.92.0) under its two jobs
  (`pipeline-repair` for main's fix agent, which it tells more through POST /agent, `pipeline-fix` for every other fix),
  hearing their runs end (`run`) and asking where the repair job sits on the model ladder (GET /settings/model-roles). It
  keeps its streaks, passes, fleet re-runs, runs waiting for a runner and owner steps in its
  own `repair.json` (`src/server/repair-store.ts`), taken over once from what the daemon kept
  (`POST /ci/repair/hand-over`), holds work while a run's failures wait to be handed over (`permissions.work`), and
  claims main lines' failures while its Main CI repair job is on a rung (`POST /ci/main-lines/claim`), so no `ci`
  automation listening on every branch puts a second agent on main.
- The views read the runs (with main's failures and the owner steps), a run's job graph, and press forget and Fix through
  the backend (`api.backend`, `src/backendRoutes.ts`); against a daemon older than the backend they read the daemon's
  own routes instead (`src/backendCall.ts`). Rerun, cancel and dispatch are the forge's, answered by the daemon.
- **Main CI repair** (`pipeline-repair`, a job of its own since 2026-12-21, suggested High). The job being on a rung of
  the model ladder (Sandbox ▸ Agent ▸ Jobs) is the owner's one switch for main's repair, as it is for every other source
  of Inbox findings: under "Not assigned" main's failure is only reported, with a decision on the failure that names the
  job, and the banner's press still starts the agent. Until 2026-12-21 the switch was the extension's own `autoRepair`
  setting (Repair failing CI, on by default), asked whatever rung the job was on, which made Pipelines the one source
  with a second switch; until 2026-11-26 the sandbox had its own. The setting is gone and what each sandbox had is
  carried onto the job once, at the first activation, before anything is claimed or caught up
  (`src/server/repair-switch/repair-switch.ts`, `POST /settings/model-roles/own`, which the daemon lets only the job's
  own extension ask): where the stored setting is off the job is taken off the ladder, and everywhere else it goes on
  the rung Pipeline fixes is on, where main's repair ran until then. Without that the new job, absent from the map of a
  sandbox whose owner placed its jobs, would read as "Not assigned" and main's repair would stop without a word. So a
  sandbox whose Pipeline fixes job sat under "Not assigned" has main's repair under it too from then on, where it used
  to start anyway. The mark that the carry was made is kept in `repair.json`, and the stored setting is never read
  after it; a carry the daemon refused is tried again at the next activation, and until then an off not yet carried
  keeps repairs off. No event says a job moved on the Jobs page, so the backend reads where the job sits when it is
  asked, keeps the answer for five seconds, and brings the claim on main lines up to date at each frame of the CI feed
  and each settled turn: a failing run's own frames while it is still going move the claim before its failure arrives.
  While the job is on a rung, main's fix agent owns
  the failure from its first failed job until a run of every failing workflow passes (since 2026-12-04): every later
  failure goes to it, whatever commit brought it, with no turn limit. A turn that fails or is cut off is set going again
  by itself after a wait that doubles from 2 minutes to an hour (`retryAt` on the failure); an agent gone, archived or
  refusing words is replaced by a fresh attempt; a turn that changed nothing waits for the next failure, or for a
  computer its owner step waited on to come back (below). Only a person's
  stop hands the failure back, and their next press or message to the agent gives it back. Until then it had three
  turns and handed back on any turn that changed nothing, failed or was cut off: main failed 129 runs over 14 days
  (2026-11-20..12-04) while the failure sat handed back about twenty times, each waiting for a Continue press, with
  every newer failure reaching nobody. A failure handed back that way is picked up again at the backend's next start.
- **A main run only the CI runners failed** starts no agent: its failed jobs are re-run at once, and when the runners
  fail it again, after 30 minutes, then 1, 2 and 4 hours (`src/server/runner-waits.ts`, since 2026-12-22). Meanwhile the
  Inbox files it as waiting on others, with when it runs again; with the re-runs spent it is the reader's, as "the CI
  runners failed it, not the code", without a Fix. It comes off when it passes, fails on its code, or a newer run of its
  workflow finishes. Until then the one re-run at once was all: the forge had no macOS runner free for either, and main's
  Mobile workflow stood in the Inbox at "failed, nobody is on it" beside a Fix the press would have refused.
- **A fix agent on any other failing branch** (`src/server/branch-fixer/branch-fixer.ts`, since 2026-12-21). While
  the Pipeline fixes job is on a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), the sandbox
  starts the board's own Fix for a failed run on a branch that is no main line, as the extension, with no browser open.
  One agent a branch, on the newest failed run of its head commit, read by the rule the Inbox reads it by
  (`openFailures`), and once a commit: a branch any attempt was ever made at on that commit (live, ended or archived) is
  not started again. A fix the agent pushed is a new commit, so what ends a chain of fixes that do not work is the
  branch's own count (2026-12-22): one that failed on three commits in a row with an agent put on each
  (`TRIES_IN_A_ROW`) is the reader's until it passes, and each agent after the first is told which came before it. The
  count is read off the runs the board keeps. Left alone too: a branch with a
  fix still going from an older run, one with a newer commit still running (its runs clear the failure or become it), a
  release tag, and a run of a fork's commit (`PipelineRun.fork`), whose code and logs are a stranger's, so only a
  person's press starts an agent there. A run the runner failed rather than the code starts nobody and keeps "Not the
  code" with Re-run. The bounds are the sandbox's own, over every source of problems together: only what failed in the last
  three days, three agents at a time (main's fix agent and pressed ones count), twelve starts a day. The backend says what
  is owed may have moved at activation and after a gap in the event stream, as a run finishes on such a branch and when one
  of this extension's fix conversations settles; the sandbox asks a moment later, and again when an agent's turn ends while
  something waited for room. A job put on a rung is noticed at the next of those. With the job under "Not
  assigned" a branch waits for a press again. Main's repair is the other job, and either may be on a rung without the
  other. Until then
  every branch's failure waited in the Inbox at "failed, nobody is on it": four failed `extension admission` runs on the
  registry's `bump/intentic.*` branches sat there for twelve hours.
- **Push branch fixes** (`pushBranchFixes`, on by default, since 2026-12-22): that agent, and a pressed Fix on such a
  branch, pushes its fix to the failing branch itself (`src/server/branch-fixer/branch-push.ts`). It moves its own
  branch onto the failing one before it reads or changes anything, since its checkout is the workspace's main tree, pushes
  without force, and moves back, so nothing waits to land. A cause in another repository of the workspace (a bump branch
  whose check refuses the commit it pins) is fixed and pushed on that repository's main line, only while Push main's fixes
  is on too, and the bump is dispatched so the branch takes it. A fork's run, a release tag, a main line and a ref nobody
  pushes to (a merge request's, a merge queue's) go through review as before, as every branch does with the setting off,
  and as a push the forge refuses for good does. The turn ends on `Pushed: <sha>`, kept per agent in `repair.json`
  (`pushes`) and served with the runs, so the row and the Inbox say "Fix pushed" where the agent's empty branch would read
  "Nothing changed", and the failure is nobody's move until a run answers it; after a day without one it is the reader's
  ("fix pushed, nothing is checking it"). Until then each of these agents ended on a Land press, and the landed fix still
  waited for a push.
- **Push main's fixes** (`pushFixes`, on by default): main's fix agent commits and pushes its fix to the main line
  itself (`src/server/ci-fix.ts`, `pushNote`): its own commits alone, rebased onto the remote's branch from the commit
  its turn began on (the workspace's main tree, which may hold commits nobody pushed), never by force; then it empties
  its branch, so nothing waits to land, and ends its turn on `Pushed: <sha>`, which the backend keeps on the failure
  (`pushed`, `src/server/owner-steps/owner-steps.ts`). The main tree follows the remote by itself (the sandbox's
  `followOrigin`). A failing workflow a push does not run (a nightly) it dispatches on the main line after pushing. Off, its fix waits on
  its branch for the owner to land, commit and push, as every fix did before.
- `agents ci` reads what main is known to fail on from the backend's `main_failures` tool through the turn's own shell
  door (`POST /tools/pipelines`, which finds the extension's server by name though the turn mounts it inside the inbox),
  with what the sandbox's own test runs at main saw fail from the daemon (`GET /ci/main/local`). An agent reads the same
  text as the `ci` source of the one `inbox` server's `findings` (`contributes.tools.inbox`, the backend's `findings`
  tool, which narrows by repository); no turn mounts a `pipelines` server since 2026-12-19.
- **In the Inbox** (2026-12-19, extension API 2.81.0). The browser half registers each breakage as the host's CI finding
  (`src/attention/inboxSource.ts`, `api.inbox`): every failing branch, failing main line and failed release, read by the
  tile's own rule (`src/attention/attention.ts`, which now hands each breakage over whole: the fix agent speaking for it
  and its newest failed run) for whose move it is. A row opens that run's graph in the side panel (the run side view),
  or the board on its repository once the run has left the board's window; its press is the board's Fix on that run. The
  board leaves the rail for the Inbox's tile and is one of the Inbox's places, in the column the host docks beside it
  (2026-12-20); a host without an Inbox draws its own tile.
- Its manifest offers the "Fix failing CI" automation template (2026-11-26, from the sandbox's own catalogue): an agent
  woken by the core `ci` source the moment a branch that was passing breaks, for any repository, not only main.
- Its manifest declares two jobs (`contributes.modelRoles`, both suggested High), which the owner places on a rung of
  the model ladder in Sandbox ▸ Agent ▸ Jobs: **Pipeline fixes** (`pipeline-fix`; 2026-11-26, from the sandbox's own
  table under the same id) and **Main CI repair** (`pipeline-repair`, split from it on 2026-12-21). Which one a turn
  runs as is decided by whose agent it is (`src/server/ci-fix.ts`). Main's one fix agent is the repair job's, every
  turn of it: the start the backend makes at main's first failed job, each message it is told (a later failure, being
  set going again, a computer back), the fresh attempt that replaces it, and a press on a run of a failing main line,
  which continues it. Everything else is a pipeline fix: a press on any other run, and the agent a failing branch gets
  without a press. A press starts its turn as whoever pressed, so the model they picked on the button applies; the
  agents the backend starts and every message main's is told run on the job's setup, since the sandbox drops any model
  an extension names on its own (2026-12-14). Each job being on a rung is also the owner's switch for its agent starting
  without a press (above), and the two are independent.
- The tile appears only when a GitHub or GitLab `cli` capability is connected. The board shows the open project's
  repositories, ranks them by how loudly they ask (`src/repoStandings.ts`) and draws each run's jobs as a layered graph
  (`src/graph/pipelineDag.ts`). A GitHub run is drawn the way GitHub's own run page draws it: the same columns, cards and
  order, with every job the workflow declares, including the ones the run has not reported yet or never ran.
- The strip above every job graph switches its layout between Columns (stages left to right, as above, fitted into a
  band) and Rows (stages top to bottom, each job one line of status, name and duration, a call its card's jobs share
  named once above them). Rows draws the run whole and as tall as it is, and the wheel scrolls the page over it instead
  of zooming. The choice holds for every graph in this browser: the board, the full-screen dialog and the side panel
  (`src/graph/graphLayout.ts`). A side panel narrower than 36rem always draws Rows and shows no switch.
- A failing main-line branch is one incident card above its repository's runs (`src/fixes/MainFailureBanner.vue`, in
  `RowGroup`'s `lead` slot rather than its list), drawn so it cannot pass for one more run: a danger rim, a bar down its
  edge, a filled header and a square plate where rows have round status glyphs. Its header reads in the order a reader
  asks: one title row holding the branch and since when, who has it (a pill that opens the agent), Mark resolved and the
  one press; then one sentence on where the fix stands and the reader's move; then each failing workflow as an aligned
  row of name, jobs (a link to its failing run) and what blocks it (`failingWorkflowsOf`, from the contract's
  `workflows`), whether or not the board lists that run: the backend keeps a failure per workflow, so a nightly that
  fails while every CI run passes keeps main failing over a board of green rows, and the card is where the reader learns
  which. A row's blocker and its press wrap under its jobs as one unit in a narrow pane, and in a card narrower than
  28rem Mark resolved is its glyph alone, so the pill and the press keep one line on a phone. The sentence is read off
  the agent's live stance (`storyOf`): working, waiting on you, ready to
  review, landed ("commit and push it: the next run on main shows whether it worked"), being measured by a run that
  started after it landed, stalled (the push happened, and no failing workflow has a run going or a push's run to come:
  each was cancelled, runs on a schedule, or has gone quiet), new failures after landing ("New failures found", with
  "Fix now" even while the run is still going), or handed back by a person's stop (an older daemon's other hand-backs
  keep their two-word reasons from the contract's `MainFailureHandBack`). Between its turns the agent still owns the
  failure, and the block says what it does next rather than its card's ending: going again by itself at a time
  (`retrying`), its pushed commit measured by the run it set off (`pushed`, then being measured or stalled; a run carries
  the push by its commit or by starting after it), or standing by for the next failure (`ended`). The title row's pill
  says the same ("Retries at …", "Fix pushed", "Standing by", `src/fixes/fixerPill.ts`). Only a run of one of the failing workflows says anything about them: before 2026-11-03 a
  Scorecard or CodeQL pass after the push read as "newer runs on main pass" while CI itself had been cancelled.
- Each workflow line says what stands between it and passing, and the press that clears it (`blockerOf`): a run of it
  going now; its newest run cancelled after the failure (that run is drawn in the block, with its own Re-run); a
  scheduled workflow, with Run now (`ci.dispatch`, a fresh run on the branch's head rather than the old commit again);
  or quiet for days, with when the backend drops it by itself (`MAIN_FAILURE_STALE_MS` after it last failed) and Stop
  tracking (`ci.forget`). Jobs that ran out of time are marked, since GitHub calls them cancelled. The header's since is
  the longest-failing workflow's (`failingSince`) and each line's own is in its run's tip, so the common case no longer
  prints one date twice; the agent's pill counts its attempts once there has been more than one, and Mark resolved ends
  the whole failure behind a confirm. Auto-fix still collects a run's
  failures until it finishes or reaches its wait cap; the manual press starts with the failures reported so far,
  and only additional failed jobs follow automatically. A newer run with no failures reported keeps the measuring
  state. Under the header
  sit the runs it is about (`coveredRuns`: the branch's failures nothing has passed since, the ones the backend names
  failing whatever passed on a later commit, its runs still going, and each failing workflow's newest run when it was
  cancelled after the failure, so the block agrees with the forge's own page), indented and joined to the header's plate by a
  drawn lane, a trunk with an elbow into each run's status glyph, measured from where they sit so it survives a row
  opening into its job graph. Every other run follows in time order. It never shows the daemon's sentence or a turn's
  error: those are in the agent's conversation. The agent is joined by the id the failure names (`fixer`), never by a
  later run's derived id (`src/fixes/mainFailures.ts`).
- One fix control per breakage. On a failing main line it is the block's: the runs inside show the run, Re-run and
  Cancel, and no Fix, Continue, Start over or agent pointer (`leadsRows`), since every press on main goes to the same
  agent anyway. The block's press is the rows' own split button, so its caret still re-points the model and, over an
  agent that already tried, ends in Continue or Start over. Any other branch keeps "Fix with agent" on its failed run
  rows, except beside a landed fix (the next push measures it, which its chip says) or a step outside the repository;
  the backend presses it by itself for a fresh failure nobody was on (above), and the row then shows that agent's chip
  like a pressed one's. A landed fix never promotes Re-run: it is uncommitted in the workspace, and a re-run repeats the
  commit that failed.
- The badge counts what CI owes the reader, not what is shown failing (`src/attention/attention.ts`): a failure nobody
  is on, one whose fix agent a person stopped (or an older daemon handed back), a fix waiting for an answer or a review, a landed fix
  still to push (a release's: to release again), a step outside the repository, a pushed fix nothing is measuring.
  Danger only for a failure with nobody on it; a step or a stall is a warning, the rest the ordinary tone. A failure a fix
  agent is working, one waiting on its allowance, one a run is measuring, and main's fix agent between its turns
  (retrying, its push waiting for its run, standing by) need nobody: it rides the tile's running mark ("1 being fixed") beside the runs
  in flight. A failing main line is read through the backend's failure and its banner's story, so the tile and the banner
  agree; any other branch through its head commit's failed runs and their fix agents. A branch with no fix agent and no
  run of any kind for a week has gone quiet (`src/ciStreaks.ts`, `QUIET_BRANCH_MS`) and no longer counts, nor ranks its
  repository as failing on the board, though its failed run stays listed: a pull request merged or closed on a failing check
  leaves its branch failing forever, and nothing in a run says the request is over (since 2026-12-15, after two merged
  registry listings held the tile at 2 for a week). It counts only the open project's
  repositories, as the board shows them, and never clears on viewing. `startCiAttention` polls the runs, and the fleet's
  roster when anything failed, from activation, so the badge is live while the board is closed. Until 2026-11-12 it
  counted every branch whose last commit failed, tags included, so a failed release whose fix had landed kept it at
  "1" for hours with nothing to do on the board but start a third agent.
- A repository's runs no runner has taken for 3 hours are one breakage of their own, whatever their branches
  (`stuckQueues` in `src/attention/attention.ts`): "4 CI runs are stuck in the queue". Added 2026-12-22, after every
  runner of one was held down for 16 hours, eight pushes of main went unchecked, and the board said only "queued".
- A release tag (`v1.2.3`) is no branch: nothing newer ever lands on it (`src/ciStreaks.ts`, `releaseFailures`). Each
  release workflow's newest finished run is its state: open while it failed, history once a later release's run of the
  same workflow passes, or the failed run itself is re-run to a pass.
- No commit fixes some failures: a field in a store's dashboard, a secret's value, an account setting. What the agent's
  tools reach outside the repository is its own to do (a runner, a scheduled task or Docker on one of the owner's
  connected computers, a re-run), since a step handed over as "on omen, run this script" left main failing for twelve
  hours (2026-12-04). For the rest the fix prompt asks the agent to open its final message with `Owner step: …` instead of
  committing something for its sake; the backend keeps
  that line per agent (`src/server/owner-steps/owner-steps.ts`, the contract's `ownerSteps`) and the row shows "Step for you" with it, and
  promotes Re-run, which measures the step once it is taken. A step can wait on a computer that is away: from
  2026-12-08 21:09 UTC the Windows release smoke failed on the runner jurek, whose engine had been uninstalled, and the
  agent ended each turn on "Owner step: on jurek, … get Intentic's Docker engine running again" after its devices tool
  answered `"jurek" is not connected right now`; when jurek came back at 2026-12-09 22:53 UTC nothing woke it. Since then
  the backend keeps with each step the computers it waits on that were away as its turn ended, those it names and those
  the turn was told are not connected (`awayOf`, reading the turn through GET /agents/{id}/transcript and the daemon's
  device list), and hears the owner's computers come and go (`permissions.events: ["devices"]`). Once one of them has
  stayed connected for 2 minutes, main's fix agent, idle on that step, is told it is reachable again and the step may now
  be its own (`src/server/owner-steps/device-return.ts`, `reachableWords`). Once per step: a computer that keeps
  dropping and redialling never settles, and one that comes back again before a later turn ends on a step it was away
  for wakes nobody. On a failing main line the banner says it, and the step
  outranks both what the agent holds and a "no fix found" hand-back (an agent that names a step commits nothing, which
  the fix agent hands back as no change): one sentence, then the step itself rendered as markdown (its commands are code)
  under a rule, folded to four lines with Show all, and Continue fix drops to quiet since the step is the move. Until
  2026-11-25 the step was spliced raw into the sentence, backticks and all, as one paragraph of up to 600 characters.
- "Fix with agent" asks the backend to start a fix conversation, as whoever pressed (`api.caller`, handed back to
  POST /agent). Its id is derived from the run, so the board pairs
  runs with their fixes without a store of its own (`src/fixes/ciFixes.ts`). Ids minted before 2026-11-12
  (`ci-fix-<repo>-<run>`, later attempts `-attemptN`) are still read: a run with attempts under the old spelling keeps
  that family (the contract's `ciFixBase`), so a press continues it rather than opening a second attempt 1. A plain press runs on its job's
  setup (`pipeline-repair` on a failing main line, `pipeline-fix` anywhere else), which POST /agent resolves; the button's `fallback` is still sent for a daemon older than the backend, which
  runs it when no pinned model can (`src/usePipelines.ts`).
- The press opens the agents board at once (`api.chat.launchAgent`) rather than when the backend answers. The backend
  reads the failed jobs' list and whole logs before any agent exists (about 1 s and 2 s for a 4 MB log on GitHub), so
  a dashed card on the board stands in for the agent meanwhile: the title it will wear (the contract's `ciFixTitle`),
  "Reading the failed jobs' logs" and the seconds so far. The agent's own card takes its place once it exists, and a
  refusal (a runner failure, an attempt already in play) is said on that card, with the way back here.
- A failed row that would offer a fresh agent first asks the backend's `verdict` route whether the code is what failed,
  read as the press would read it (`src/fixes/useRunVerdict.ts`; its logs are kept, so the press reads them off disk).
  When nothing in the code failed (a runner that died, a cancel no step of the repository caused), the row says "Not the
  code" beside its status with the reasons in its drawer, Re-run takes the bright tier, and Fix becomes a quiet "Fix
  anyway" that sends `force`. Until the verdict lands the row offers Fix as before; a press refused as no code failure
  asks the verdict again (2026-12-09: until then the board offered Fix with agent on such a run and the press ended on
  a card reading "Not a code failure").
- When the button's model has no allowance left, the press shows the time the allowance comes back, by the same rule
  the composer's Send uses (`api.models.allowance`). Pressing it opens the fix conversation now and books its task for
  that time (`sendAt`, `sendAtReopen`), naming that model, so picking a model with no allowance schedules the fix for
  later. Until it starts, its chip says Scheduled (the contract's `fixStance`).
- Under the runs, a Runners section shows the self-hosted GitHub Actions runners on the owner's connected computers
  (`src/runners/`). It asks the daemon's device list which live computers advertise the `ci-runners` feature (a Linux
  agent: runners are systemd units), then reads each one through `GET /system/devices/{id}/ci-runners` every 15 s while
  the view is open. A computer gets a group when it has runners, when its CI fleet service is installed, or when the read
  failed, which says why in the daemon's words; with none of those the section draws nothing. A group's head says the
  fleet service's state (running and its version, not answering with its problem, or not installed, which leaves the
  runners read-only) and, where the service holds test-memory slots, how many of them CI may use. Each runner row has a
  status glyph (a busy runner spins like a running run), its name and light-lane mark, what it is doing (its job and for
  how long, idle, held down and why, draining, or a systemd unit that is gone and needs registering again), its version,
  and the presses the fleet service takes for it as it stands (`runnerPresses`): Start for a stopped, failed or held
  runner; Drain, Restart and Stop for a running one, with Stop refused mid-job in favour of Drain; its log; and Remove,
  behind a confirm. Each press answers in the daemon's own sentence under the computer and reads it again at once. "Add
  a runner" suggests the next `<host>-worker-<n>` name and the labels docs/ops/ci-runner.md gives (`intentic,desktop`,
  or `intentic-light` alone for a `-light-N` name), for one of the workspace repositories with a GitHub remote. The fleet
  service's last janitor, keeper and prune pass sit folded at the foot of the group. The section is drawn only for an
  owner or a maintainer, the floor of the runner routes.

## Key files

- [src/extension.ts](src/extension.ts) — registers the rail view: when it shows, its badge and its warm-up query.
- [src/PipelinesView.vue](src/PipelinesView.vue) — the board: repository picker, failing main lines, run rows.
- [src/ciStreaks.ts](src/ciStreaks.ts) — when a branch counts as failing, and a release's failures apart from it.
- [src/attention/attention.ts](src/attention/attention.ts) — what CI owes the reader, the rule behind the badge.
- [src/fixes/mainFailures.ts](src/fixes/mainFailures.ts) — a failing main line and its one fix agent, joined by the fixer's own id.
- [src/runners/runnerFleet.ts](src/runners/runnerFleet.ts) — the Runners section's reading: which computers get a group, a runner's words and presses.
- [src/graph/pipelineDag.ts](src/graph/pipelineDag.ts) — a run's flat job list turned into layers, cards and GitHub's order.
- [src/server/server.ts](src/server/server.ts) — the backend's activation: what it hears, claims, takes over and serves.
- [src/server/main-fixer.ts](src/server/main-fixer.ts) — main's one fix agent: streaks, handovers, retries, replacements, a person's stop.
- [src/server/repair-switch/repair-switch.ts](src/server/repair-switch/repair-switch.ts) — the owner's switch for main's repair: its job being on a rung, the old setting carried onto it once, and the claim on main lines that follows it.
- [src/server/branch-fixer/branch-fixer.ts](src/server/branch-fixer/branch-fixer.ts) — the fix agent any other failing branch gets without a press: which branches are owed one, and what may move that.
- [src/server/runner-waits.ts](src/server/runner-waits.ts) — a main run the CI runners failed again: its later re-runs, and when it is the owner's.
- [src/server/main-words.ts](src/server/main-words.ts) — what main's fix agent is told: its opening, later failures, being set going again.
- [src/server/owner-steps/device-return.ts](src/server/owner-steps/device-return.ts) — a computer an owner step waited on coming back, and the one wake it gives.
- [src/server/board.ts](src/server/board.ts) — the board's backend: runs with main's failures, a run's job graph, forget, Fix.
- [src/server/daemon.ts](src/server/daemon.ts) — every daemon route the backend asks, and nothing else.
- [src/backendCall.ts](src/backendCall.ts) — a view's call to the backend, or to an older daemon's own route, and back to the backend when that route is gone.

## Commands

```sh
pnpm --filter @intentic/ext-pipelines test
pnpm --filter @intentic/ext-pipelines build    # dist/server.js, the backend bundle the image carries
```
