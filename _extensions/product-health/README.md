# product-health

The Product health board: what PostHog finds wrong in your product (errors, firing alerts, health checks, Inbox reports), each with the press that puts an agent on it. Since 2026-12-19 what it owes you, and what an agent is fixing, are also the Inbox's PostHog findings, and the board opens from their rows rather than from a rail tile of its own.

```mermaid
flowchart LR
    posthog["PostHog<br/>REST API"] -->|"a round every 10 min<br/>posthog.ts"| backend["backend<br/>poller · findings · code links"]
    alerts["PostHog error alerts"] -->|"/door/…/hook/&lt;token&gt;<br/>a nudge, body unread"| backend
    backend -->|"GET /snapshot"| view(["Product health board<br/>its rows in the Inbox"])
    view -->|"Fix with agent"| backend
    backend -->|"POST /agent as the presser,<br/>or unasked as the extension"| agent["Fix conversation<br/>health-&lt;id&gt;"]
    backend -->|"/listeners/posthog/dispatch"| autos["Automations<br/>held to the strangers floor"]
    backend -->|"mark fixed · dismiss · snooze · claim"| posthog
    tools["agent tools: the inbox server's<br/>findings · brief → findings · finding_brief"] --> backend
```

- Built in, like Pipelines: the view compiles into the web bundle and the backend (`dist/server.js`) is baked into the
  image. It also carries the **PostHog card**, its skill and the CLI's image fragment, which lived in connectors until
  2026-11-27: the daemon serves a connection's credential only to the extension that contributes its card, and this
  backend needs the key to read PostHog. Saved connections kept their id (`cli:posthog`) and resolve here unchanged.
- The board is there when the sandbox advertises the Product health backend and has a PostHog connection. Multiple
  connections share one board, and each row names its connection.
- **In the Inbox** (2026-12-19, extension API 2.81.0). The browser half registers its findings as the host's PostHog
  findings (`src/inboxSource.ts`, `api.inbox`): what owes the reader by the board's own rule (`src/owed.ts`) and what an
  agent is fixing, toned as the tile was, with the board's fix press. A row opens this board with its finding open
  (`?finding=`). Left out of the Inbox, since none is a problem to act on now: experiments to decide, setup advice,
  quiet alerts and anything snoozed; the board keeps them. A host without an Inbox draws the board's own tile. The
  agent tools (`findings`, which narrows by connection with `where`, and `finding_brief`) are reached through the one
  `inbox` server (`contributes.tools.inbox`), not a server of their own.

## What a round reads, and what it becomes

Every ten minutes, and within a minute of a nudge, the backend reads each connection's lists once and turns them into
findings (`src/server/sources.ts`, pure and tested). A finding's **lane** is the decision that matters most:

| Source | PostHog | Lane |
| --- | --- | --- |
| Health checks | `health_issues` (active, and the recently resolved ones a re-raised check is matched to), plus each one's detail for PostHog's own `remediation` | `fix`; a PostHog setting (`authorized_urls`, anything about warehouse, billing or integrations, or guidance only for a person) is the owner's `step` |
| Errors | `error_tracking/query/issues` (active, last 7 days): the top five always, past them only new ones or ones that came back | `fix` |
| Insight alerts | `alerts` | firing is `fix`, a broken alert `setup`, the rest `watch` |
| Inbox reports | `signals/reports` | ready and unclaimed is `fix`; waiting on a person is a `step`; claimed elsewhere or with a pull request open is `watch` |
| Setup advice | `error_tracking/recommendations` | `setup` |
| Experiments | `experiments` running past two weeks, or ended with no conclusion | `decide` |

Every path is the one PostHog's own agent CLI calls for the same tool, recorded on 2026-11-26, and every answer is
parsed loosely, so a field PostHog adds never fails a read. Rate limits are per organisation and shared with everyone
using it, so a round asks each list once and reads at most five details of each kind; a source that fails is said on
the connection and leaves the others standing.

## Things worth knowing before you edit this

- **The badge counts what is owed, not what is red** (`src/owed.ts`, the rule Pipelines settled on). A finding counts
  when its next move is the reader's: nobody is on it, its agent ended or handed it back, its agent waits on an answer
  or a review, its fix landed and has to ship, or no commit fixes it. An agent at work, decisions, setup advice and
  quiet alerts are shown and never counted. Danger only for something critical nobody is on. Viewing never clears it.
- **The agent is found by its id, never a store.** Every attempt at a finding derives from `fixBase` (`health-` and two
  FNV digests of the finding's id), and attempt 2 onward is `<base>_<n>`, the contract's spelling, so the plan for a
  press is `planFixAttempt` (continue an ended attempt, refuse a second one while one is in play, start over on request)
  and the stance on a row is `fixStance`, as on the Pipelines board. An automation's wake is joined by the conversation
  its dispatch opened instead (`woken` in the state).
- **An agent starts without a press on a fresh finding** (`src/server/auto.ts`, since 2026-12-21). After each round
  the backend presses Fix itself, as the extension, for an error, a firing alert or a failed health check a fix is owed
  on and no agent was ever joined to. Only while the `product-health-fix` job is on a rung of the model ladder
  (Sandbox ▸ Agent ▸ Jobs): taken off the ladder, the job waits for a press again, and there is no second switch.
  Never an Inbox report, since starting on one claims it in PostHog and nothing writes to PostHog by itself. The rule
  every source of findings shares (`@intentic/sandbox-contract/state/fixes/auto-fix`) bounds the rest: once per finding,
  only what PostHog saw in the last three days, three agents at a time, twelve starts a day. What a round has just
  handed the listener is left to the next round, so an automation woken on it is not doubled.
- **What came from users' browsers is fenced.** An exception's message, a frame, a check's payload and even a health
  issue's title may carry somebody else's words. The brief (`src/server/brief.ts`) puts them between marks carrying a
  fresh random nonce nothing inside can know, keeps PostHog's own `remediation` outside as trusted guidance, and every
  fix turn is marked `outsideWake: "PostHog"`. The listener declares `strangers: "report"`, so an automation's wakes
  are held to the owner's floor for a stranger's report. The view renders all of it as text.
- **A step the agent names outranks its stance.** A fix turn told that no commit fixes it ends with `Owner step: …`;
  the backend hears the run end (`permissions.events: ["run"]`) and the row shows the step as the owner's.
- **Writes are presses, and a maintainer's.** Mark fixed resolves the issue in PostHog (`pending_release` is refused
  there now), and PostHog's own reopening is what turns the row red again as "came back". A health check is never
  reopened: one that finds the same thing again opens a new issue the next morning, so a round also reads PostHog's
  resolved health issues and matches the new one to the press by check (kind, plus the SDK or warning it is about).
  The checks read the last seven days, so for eight days after the press the new issue is watched, not owed ("should
  clear by …"); still raised after that, it came back. A health issue's snooze is
  PostHog's own; anything else snoozes here for a week. Dismiss is only for setup advice. Starting an agent on an Inbox
  report claims it in PostHog, so its own agent or another sandbox's does not start on it too. Nothing writes to PostHog
  by itself.
- **The alert door never reads its body.** `Send alerts here` creates PostHog webhook destinations for the three
  error-tracking lifecycle events, pointed at `/door/<id>/hook/<token>`; a post there only brings the next round
  forward, and the token keeps strangers from spending PostHog's budget even that way.
- **Links go to the connection's real host**, never the credential gateway's address that `posthog-cli` hands back.

## Key files

- [src/server/server.ts](src/server/server.ts): the backend's activation: routes, tools, the door, the run events.
- [src/server/posthog.ts](src/server/posthog.ts): PostHog's REST API as far as this reads and writes it.
- [src/server/sources.ts](src/server/sources.ts): what a round read, as findings and their lanes.
- [src/inboxSource.ts](src/inboxSource.ts): the findings as the Inbox's.
- [src/server/poller.ts](src/server/poller.ts): one round per connection, its details, code links and transitions.
- [src/server/joins.ts](src/server/joins.ts): where a finding points: the SDK pin, a frame's file, a release's repository.
- [src/server/brief.ts](src/server/brief.ts): what an agent is handed, and the fence around users' words.
- [src/server/fix.ts](src/server/fix.ts): Fix with agent, on the contract's attempt plan.
- [src/server/auto.ts](src/server/auto.ts): which findings get Fix pressed for them, and when.
- [src/server/wake.ts](src/server/wake.ts): waking automations through the `posthog` listener.
- [src/owed.ts](src/owed.ts): what a finding owes the reader, the badge's rule.
- [src/ProductHealthView.vue](src/ProductHealthView.vue): the board, in the order its sections owe a decision.

## Commands

```sh
pnpm --filter @intentic/ext-product-health test
pnpm --filter @intentic/ext-product-health build    # dist/server.js, the backend bundle the image carries
```
