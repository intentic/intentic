# problems

One board of what is wrong with your product and what it runs on, each problem with a button that puts an agent on it.

It reads PostHog, checks your repositories declare, and problem feeds you connect. What needs you is also in the Inbox
and in Attention on the Agents board.

## Declaring checks

`.intentic/operations.json` in any repository of the workspace, read at HEAD:

```json
{
    "checks": [
        {
            "name": "Status page",
            "url": "https://status.example.com/api",
            "for": "5m",
            "expect": [{ "at": "overall", "is": "ok" }, { "at": "updatedAt", "within": "15m" }],
            "hint": "Where it runs and what to read first."
        }
    ]
}
```

It is told after being wrong for `for`. The whole shape is in [checks.ts](src/server/watches/checks.ts). What a feed's
address answers is in [its skill](skills/problem-feed/SKILL.md).

## Rules

- What users' browsers or a service said is fenced in an agent's brief as data.
- What runs starts an agent at once when critical. That agent changes nothing in production.
- PostHog's errors, alerts and health checks start agents too. A PostHog Inbox report never does: starting claims it in
  PostHog, and nothing writes there without a press.
- An agent's tools leave out what PostHog found unless its turn holds the PostHog card.
- A landed fix gets time to clear its problem: 8 days for a health check, a day for the rest. An error stays until marked
  fixed.
- **Have agent do it** is a maintainer's yes to the step as written, and to nothing else.
- When no host answers, this sandbox is offline, and nothing is reported.
- PostHog's rate limits are shared by its whole organisation, so each read asks each list once.
- The two jobs and the two state folders keep the names of the extensions this one replaced. Choices and history are kept
  under them.

## Key files

- [reader.ts](src/server/reader.ts): what another place to read has to be.
- [posthog/](src/server/posthog/reader.ts): PostHog's half.
- [watches/](src/server/watches/reader.ts): checks and feeds.
- [owed.ts](src/owed.ts): whose move a problem is.
- [wire.ts](src/wire.ts): one shape for every problem.
- [fix-closing.ts](../../_shared/sandbox-contract/src/state/fix-closing.ts): how an agent's last message is read.

## Commands

```sh
pnpm --filter @intentic/ext-problems test
pnpm --filter @intentic/ext-problems build
```
