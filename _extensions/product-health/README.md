# product-health

A board of what PostHog finds wrong in your product (errors, alerts, health checks, reports), each with a button that puts
an agent on it.

What needs you also appears in the Inbox. The extension also carries the PostHog connection card and skill.

## Rules

- The PostHog card lives here because the daemon gives a connection's key only to the extension that owns its card.
- A landed fix waits for PostHog to clear a health check (8 days) or an alert (1 day), and so does one an agent found
  already in, until the day it named. An error stays until marked fixed.
- A step only you can take is shown whole, with why. **Have agent do it** is a maintainer's yes to that step and nothing else.
- Nothing writes to PostHog by itself. Marking fixed, dismissing, snoozing and claiming are presses.
- Error messages and frames come from users' browsers. The brief fences them off from the agent's instructions.
- A PostHog Inbox report never starts an agent by itself, because starting claims it in PostHog.
- The alert webhook never reads its body. It only brings the next read forward.
- PostHog's rate limits are shared by the whole organisation, so each read asks each list once.

## Key files

- [src/server/server.ts](src/server/server.ts): routes, tools and the alert door.
- [src/server/posthog.ts](src/server/posthog.ts): PostHog's API.
- [src/server/sources.ts](src/server/sources.ts): turning what was read into findings.
- [src/server/problems.ts](src/server/problems.ts): which findings start an agent by themselves.
- [src/server/brief.ts](src/server/brief.ts): what an agent is told.
- [src/owed.ts](src/owed.ts): what waits for you.
- [fix-closing.ts](../../_shared/sandbox-contract/src/state/fix-closing.ts): how an agent's last message is read.

## Commands

```sh
pnpm --filter @intentic/ext-product-health test
pnpm --filter @intentic/ext-product-health build
```
