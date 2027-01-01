# pipelines

A board of CI runs from your GitHub and GitLab repositories, with agents that fix failing branches.

The views run in the editor; the backend runs in the daemon. The daemon collects the CI runs. A failing main branch gets
one agent that stays on it; any other failing branch gets one per commit. Re-run, cancel and fix are buttons on the board.

## Rules

- Whether an agent starts without a press is set by where its job sits under **Sandbox ▸ Agent ▸ Jobs**: **Main CI
  repair** for main, **Pipeline fixes** for other branches and releases.
- Never start an agent by itself on a fork's run: the code and logs are a stranger's.
- A failing main branch has one agent and one Fix button. Do not add per-run fix controls there.
- With the push settings on, agents push their fix without force. Release tags, forks and merge request refs still go
  through review.
- A branch that fails three commits in a row with an agent on each is left to you, and so is a release workflow after
  three releases.
- A release that fails on what an earlier release did, whose agent left you a step, shows that step. No new agent starts.
- Only runs of the failing workflows say anything about a failure. Another workflow passing does not.
- A run that only the runners failed is re-run, not given an agent.
- The badge counts what waits for you, not what is red.

## Key files

- [src/PipelinesView.vue](src/PipelinesView.vue): the board.
- [src/server/server.ts](src/server/server.ts): what the backend hears and serves.
- [src/server/main-fixer.ts](src/server/main-fixer.ts): main's agent.
- [src/server/branch-fixer/branch-fixer.ts](src/server/branch-fixer/branch-fixer.ts): agents on other branches.
- [src/server/release-fixer/release-failures.ts](src/server/release-fixer/release-failures.ts): a workflow's failing
  releases, as one failure.
- [src/attention/attention.ts](src/attention/attention.ts): what CI owes you.
- [src/graph/pipelineDag.ts](src/graph/pipelineDag.ts): a run's job graph.
- [src/PipelineRunSide.vue](src/PipelineRunSide.vue): one run in the side panel, its tab the only heading it has.

## Commands

```sh
pnpm --filter @intentic/ext-pipelines test
pnpm --filter @intentic/ext-pipelines build
```
