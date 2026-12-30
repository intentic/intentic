# operations

What is wrong with the things you run: checks your repositories declare and problem feeds you connect. Each open problem
is in the Inbox and closes by itself.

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

`for` is how long it is wrong before you are told. `severity` is `danger` unless you say `warning`. `afterCommit` compares a
build's time with the newest commit to some paths. The whole shape is in [src/server/checks.ts](src/server/checks.ts).

A problem feed is a card on the Connections page. [Its skill](skills/problem-feed/SKILL.md) says what the address answers.

## Rules

- An agent starts by itself on `danger` alone, once. It changes nothing in production: its brief says so.
- What a service answers is fenced in the brief as data.
- When none of several hosts answers, this sandbox is offline, and nothing is reported.
- A feed that cannot be read keeps its problems open.
- A landed fix has a day to clear its problem and asks nobody meanwhile. After that the problem is yours again. An agent
  that finds nothing left to do ends on `Clears by itself: <day>, <why>`, and the problem waits until that day.
- A step only you can take (`Owner step: …`) is shown whole, with why. **Have agent do it** is a maintainer's yes to that
  step and nothing else.
- What went wrong before opens with the step it was left with then, for a month.

## Key files

- [src/server/state.ts](src/server/state.ts): when a problem opens, stays the same and closes.
- [src/server/watches.ts](src/server/watches.ts): one round of reading.
- [src/server/brief.ts](src/server/brief.ts): what an agent is told.
- [src/owed.ts](src/owed.ts): whose move it is.
- [fix-closing.ts](../../_shared/sandbox-contract/src/state/fix-closing.ts): how an agent's last message is read.

## Commands

```sh
pnpm --filter @intentic/ext-operations test
pnpm --filter @intentic/ext-operations build
```
