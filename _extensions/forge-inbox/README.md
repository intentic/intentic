# forge-inbox

A board of the open issues, pull requests and security alerts of your GitHub and GitLab repositories, each with a button
that puts an agent on it.

What needs you also appears in the Inbox and in Attention on the Agents board. The backend reads the forges through the
daemon. Failed CI jobs belong to Pipelines, and your own users' bug reports to the Issues extension.

## Rules

- This package never sees a token. It asks the daemon.
- Every write to GitHub or GitLab (comment, close, reopen, merge, Dependabot alerts on) is a person's press. The one
  exception: an agent dismisses the security alerts of its batch that are not real. It asks first for malware, and for a
  real vulnerability nothing fixes yet.
- Titles, comments and branch names may be a stranger's. The brief fences them off from the agent's instructions.
- Descriptions and comments are drawn as documents without a look of their own. A stranger's picture is a link, never
  fetched, so its server does not learn who read it.
- A changed file is read between the pull request's own two commits, and only if the pull request changes it.
- An agent starts without a press only for items whose author can already write to the repository, so a stranger cannot
  spend your allowance.
- A security alert (malware, a vulnerable package, code scanning) is handed to one batch and stays there until GitHub
  closes it, so it never starts a second agent. What waits for the next batch is shown without a button.
- Repositories whose Dependabot alerts are off are asked about once, together: turn them on, or leave them off for good.
- The badge counts what waits for you, not what is open.

## Key files

- [src/server/server.ts](src/server/server.ts): routes, tools and events.
- [src/server/round.ts](src/server/round.ts): one read over the repositories.
- [src/server/lanes.ts](src/server/lanes.ts): what each item asks of you.
- [src/server/alerts.ts](src/server/alerts.ts): batching security alerts.
- [src/server/problems.ts](src/server/problems.ts): which items start an agent by themselves.
- [src/server/brief.ts](src/server/brief.ts): what an agent is told.
- [src/ItemEvidence.vue](src/ItemEvidence.vue): what an open item shows: its words, its files, its comments.
- [src/forgeMarkup.ts](src/forgeMarkup.ts): what a stranger's markdown may draw.
- [src/changedFiles.ts](src/changedFiles.ts): a pull request's files, for the app's diff viewer.

## Commands

```sh
pnpm --filter @intentic/ext-forge-inbox test
pnpm --filter @intentic/ext-forge-inbox build
```
