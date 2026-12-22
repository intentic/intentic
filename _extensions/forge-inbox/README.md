# forge-inbox

The Issues & PRs board: the open issues, pull requests (merge requests on GitLab) and GitHub security alerts of every workspace repository mapped to GitHub or GitLab, in the order they owe you a decision, each with the press that puts an agent on it. Since 2026-12-19 its items are also the Inbox's forge findings, and the board opens from their rows rather than from a rail tile of its own.

```mermaid
flowchart LR
    forge["GitHub · GitLab"] -->|"webhook: issues, comments,<br/>pull requests, MRs, notes"| door["daemon webhook door<br/>CI feed item frame"]
    door -->|"api.events ci<br/>a nudge, no words"| backend["backend<br/>rounds · lanes · fixed-by"]
    backend -->|"/forge/items, /forge/items/read<br/>a round every 5 min<br/>/forge/alerts every 15"| daemon["daemon forge routes<br/>forge/items/"]
    daemon --> forge
    backend -->|"GET /snapshot"| view(["Issues & PRs board<br/>its rows in the Inbox"])
    view -->|"Fix · Review with agent"| backend
    backend -->|"api.problems: as the presser,<br/>or owed one nobody pressed for"| agent["forge-&lt;digest&gt;<br/>conversation"]
    view -->|"Comment · Close · Reopen · Merge"| backend
    backend -->|"/listeners/forge/dispatch"| autos["Automations<br/>held to the strangers floor"]
    tools["agent tools: the inbox server's<br/>findings · brief → items · item_brief"] --> backend
```

- Built in, like Pipelines and Product health: the view compiles into the web bundle and the backend (`dist/server.js`)
  is baked into the image. One board however many repositories, there when the sandbox advertises the backend and has
  a GitHub or GitLab connection.
- **In the Inbox** (2026-12-19, extension API 2.81.0). The browser half registers its items as the host's forge findings
  (`src/inboxSource.ts`, `api.inbox`): whose move by the board's own rule (`src/owed.ts`), the agent on each and the
  board's agent press. A row opens this board on its repository with its item open (`?repo=&item=`); the board leaves
  the rail for the Inbox's tile and is one of the Inbox's places, in the column the host docks beside every page of the
  Inbox, so the repository is picked in the header's corner (`RepoPicker`, `?repo=`, remembered), as on Pipelines,
  rather than in a column of its own (until 2026-12-20). Left out of the Inbox: items closed from here,
  and pull requests in the `pipelines` lane, which the Inbox lists once, as CI. A host without an Inbox draws the
  board's own tile, as before. The agent tools (`items`, `item_brief`) are reached through the one `inbox` server
  (`contributes.tools.inbox`), not a server of their own.
- Reading and writing the forge stay in the daemon (`_sandbox/sandbox/src/forge/items/`, typed routes under `/forge`),
  beside the CI forge clients that already hold each account's token. This package never sees a token: it asks the
  daemon, which maps a repository to its forge project the way the Pipelines board does.
- Not the issues extension (`extensions/issues`), which holds the owner's own bug reports, and not Pipelines, which
  owns a failed CI job. A pull request whose failing run the Pipelines board already shows lands in the `pipelines`
  lane here: its glyph links to that board and its row shows that board's fix agent, so a breakage has one fix
  control.

## Security alerts: a batch an agent

Since 2026-12-22 the board also holds what GitHub's own scanners find in a repository: its malware alerts
(`/security/malware`) and its open code scanning alerts (`/security/code-scanning`). `src/server/alerts.ts` cuts them
into batches, each one row and one agent:

| Alerts | When a batch is cut | At most |
| --- | --- | --- |
| Malware | The round that reads it | all of them |
| Code scanning | Once a day a repository | 20, worst first |

- **Why.** Tokens. The 1032 code scanning alerts intentic/intentic raised in 137 days, replayed: an agent an alert is
  903 agents, one a push 315, one a day 118. Severity earns no quicker lane: of its 42 critical ones, 36 were dismissed.
- **An alert is handed out once.** It stays in the batch it was cut into until GitHub says it is closed, so one nobody
  settles keeps its row and never starts a second agent. A backlog is worked down a batch a day.
- **A batch is an item.** It starts without a press under the same switch and ceilings as an issue (`auto.ts`), and the
  brief carries the whole list, a line an alert, so the agent spends no call on fetching it.
- **How one closes.** GitHub closes a fixed alert when it scans the pushed fix. One that is not real is dismissed: the
  agent puts all of a batch's dismissals, each with its reason, into one approval for the owner.
- Dependabot's ordinary vulnerability alerts are not read, and GitLab has none of these lists here. A repository whose
  scanners are off has no alerts; a token that may not read them is said on the board.

## What a round reads, and what it becomes

Every five minutes, and within a minute of a nudge, the backend lists each mapped repository's open issues and pull
requests once (`/forge/items`: one GraphQL query on GitHub, or, where no pull request is open and nothing moved since,
one REST list that answers 304; two lists and up to 30 merge request details on GitLab; at most 100 of each, and the
repository says so when more are open). It joins the failing runs the CI cache knows, and
reads the local git log for commits whose message says `Fixes #N` (`src/server/fixed-by.ts`), noting whether the
remote has them yet. `src/server/lanes.ts` turns each item into a **lane**, the decision that matters most:

| Item | Lane |
| --- | --- |
| An open issue, nobody else assigned | `fix` |
| An issue assigned to somebody else | `others` |
| A pull request whose checks fail | `checks`, or `pipelines` when the Pipelines board shows that failing run |
| A review asked of the connected account | `review` |
| Green, mergeable, not a draft | `merge` |
| A draft, changes asked for, or conflicts | `author` |
| Checks still running, a review asked of other people | `others` |
| Closed from here | `closed`, kept a day so Reopen is one press away |

A webhook delivery never carries words this far. The daemon's door checks the signature, keeps nothing of the body
but which repository and item moved, and publishes a CI feed `item` frame; the backend reads that as "read this
repository again soon".

## Things worth knowing before you edit this

- **The badge counts what is owed, not what is open** (`src/owed.ts`, the rule Pipelines and Product health count
  by). An item counts when its next move is the reader's: an issue nobody is on or whose agent gave it back, an agent
  waiting on an answer or a review, a fix to ship, a pushed fix with the issue still open, failing checks nobody is on,
  a review asked of you, a pull request ready to merge. An agent at work, a draft, an item waiting on its author or on
  other people, and a failing run Pipelines already owes are shown, never counted. Viewing never clears it.
- **The agent is found by its id, never a store.** Every attempt at an item derives from `fixBase` (`forge-` and two
  FNV digests of `<repo>:<kind>:<number>`), and attempt 2 onward is `<base>_<n>`. The sandbox plans the press
  (`api.problems`, extension API 2.92.0: a second press continues an ended attempt and is refused while one is in play),
  and the stance on a row is `fixStance`. An automation's wake is joined by the conversation its dispatch opened
  instead.
- **Fix and Review are different turns.** Both start as the person who pressed (`api.caller`), in an isolated
  worktree, under the `forge-fix` model role. Fix on an issue is told where the repository is in the workspace and to
  end its final message with `Fixes #N`, so the owner's commit closes the issue when it is pushed. Review on a pull
  request reads the diff and reports to the owner; it never posts on the forge.
- **An agent starts without a press on the owner's side's fresh items** (`src/server/problems.ts`, since 2026-12-21).
  After each round the backend tells the sandbox that what is owed an agent may have moved, and the sandbox starts Fix or
  Review for an item the press is the next move on and no agent was ever joined to. Only while the `forge-fix` job is on
  a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs): taken off the ladder, the job waits for a press again, and there
  is no second switch. Only for an item whose author can already write to the repository: the connected account's own, or
  one GitHub marks `OWNER`, `MEMBER` or `COLLABORATOR`. A stranger writes part of the brief and could spend the owner's
  allowance from outside, so their item waits for a person, or for an automation, which the strangers floor holds. The
  bounds are the sandbox's own, over every source of problems together: once per item, only what moved in the last three
  days, three agents at a time, twelve starts a day. What a round has just handed the listener is left to the next round,
  so an automation woken on it is not doubled. Until then a bump pull request whose checks failed sat at "Review with
  agent" for five hours.
- **Everything somebody else wrote is fenced.** The title, the description, comments and even branch names may carry
  a stranger's words. The brief (`src/server/brief.ts`) keeps the connected account's own words outside and puts the
  rest between marks carrying a fresh random nonce (`@intentic/base/evidence-fence`, shared with Product health), and
  every turn is marked `outsideWake`. The `forge` listener declares `strangers: "report"`, so an automation's wakes on
  a new issue, a new pull request or checks starting to fail are held to the owner's floor. The view shows all of it
  as plain text.
- **Every forge write is a person's press.** Comment, Close (with an optional comment), Reopen and Merge are
  confirmed in a dialog and checked against the presser's tier (maintainer or owner) on the backend; the daemon's
  write routes are never offered to a control token. A merge is held to the head commit the person saw, and the forge's
  refusal comes back in its own words. When a pushed commit says it fixes an open issue, the row offers Close with
  the comment prefilled with that commit. Nothing writes to a forge by itself.
- **An item closed from here may still be listed open for a moment.** The forge's lists lag; a round ignores it for
  a minute after the press, and after that reads it as reopened.

## Key files

- [src/server/server.ts](src/server/server.ts): the backend's activation: routes, tools, the CI events.
- [src/server/service.ts](src/server/service.ts): the rounds' timing, the nudges and every press.
- [src/server/round.ts](src/server/round.ts): one round over the mapped repositories, and what it keeps when a read fails.
- [src/server/alerts.ts](src/server/alerts.ts): when security alerts become a batch, and how many at a time.
- [src/server/alert-brief.ts](src/server/alert-brief.ts): what an agent on a batch is handed.
- [src/server/lanes.ts](src/server/lanes.ts): what an item asks of somebody, read off the forge.
- [src/server/brief.ts](src/server/brief.ts): what an agent is handed, and the fence around other people's words.
- [src/server/problems.ts](src/server/problems.ts): what the sandbox is told of an item to put an agent on it, which items
  may start one without a press, and the message that wakes automations through the `forge` listener.
- [src/owed.ts](src/owed.ts): what an item owes the reader, the badge's rule.
- [src/inboxSource.ts](src/inboxSource.ts): the items as the Inbox's findings.
- [src/InboxView.vue](src/InboxView.vue): the board, a group per repository and sections in the order they owe a decision.

## Commands

```sh
pnpm --filter @intentic/ext-forge-inbox test
pnpm --filter @intentic/ext-forge-inbox build    # dist/server.js, the backend bundle the image carries
```
