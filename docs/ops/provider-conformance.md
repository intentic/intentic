# Provider conformance

A release-gating test tier that drives each agent provider's real CLI, at the version the sandbox image pins, through the daemon's real adapter against a scripted local model.

The suites are `_sandbox/sandbox/src/e2e/*-wire.e2e.test.ts`. Nothing leaves the machine: no credential, no quota.

## Running it

```sh
bash _tools/scripts/ci/install-provider-clis.sh   # the pinned CLIs; --latest for newest
pnpm e2e:providers
```

With `INTENTIC_E2E_PROVIDERS=1` (the package script sets it) a missing CLI fails the run instead of skipping. A nightly `provider-canary` job runs against the newest releases; a failure means do not bump yet.

## Adding a provider

1. Pin its CLI in a pack Dockerfile under `_sandbox/sandbox/image-packs`, add the pack to `profiles.json`, and teach `install-provider-clis.sh` to read the pin.
2. Add a row in `src/e2e/runtime-conformance/runtimes.testing.ts` with a driver in `drivers/`.
3. For what only it does, add `src/e2e/<provider>-wire.e2e.test.ts`, gated with `e2eTier`.

## Opening request sizes

What a loop sends before the first word, in tokens, measured 2026-12-05 (Claude Code strong and standard on 2026-12-15, OpenCode on 2026-12-25).

| Loop | Strong | Standard | Lean |
| --- | ---: | ---: | ---: |
| Claude Code | 12,993 | 20,551 | 4,975 |
| OpenCode | 22,094 | 21,433 | 4,180 |
| Pi | 13,494 | 12,787 | 2,162 |
| Codex | 18,332 | 18,558 | 5,276 |

These leave out about 11,000 tokens of outside tool servers (browser, desktop, network, pipelines) where a loop loads them.

Budgets are 20,000 for standard and 8,000 for lean. The enforced floors are in `agent/prompt/window/harness-floors.ts`. Standard is over budget, mostly from the browser, subagent and diagnostics tools and each loop's own built-ins.

When `opening-request-budget.test.ts` or the wire suite fails on size, measure again and update the floor and `LOOP_OWN` together.
