# Benches

Measurements of the daemon's agents, run by hand with `pnpm --filter @intentic/sandbox bench:<name>`. Each script's header lists its flags.

| Bench | What it measures |
| --- | --- |
| `bench:browser-corpus` | What past browser and screen calls did and how they failed. No model. |
| `bench:browser-cost` | What the browser tools cost on fixture pages. No model, so run it before and after a tool change. |
| `bench:agents` | A real agent on fixture tasks. Spends model allowance. |
| `bench:trim` | What trimming a cold session keeps. No model. |
| `bench:ademark` | intentic beside Claude Code alone, with [ADEMark](https://github.com/zqkra/ademark)'s method. |
| `bench:harbor` | intentic on Terminal-Bench and other [Harbor](https://harborframework.com) datasets. |

The browser benches need the sandbox's Chromium, and `bench:agents` needs `@intentic/lsp` built.

## ADEMark

```sh
# needs docker and a Claude subscription token (claude setup-token)
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests B1,B3 --reps 3
```

B1 to B4 count tokens. C1 is a parallel build graded by our own tests (`ademark/c1-tests/`), so it does not compare with ADEMark's C1. C1 varies a lot: compare medians of three runs. Published runs are in [ademark/results](ademark/results/README.md).

## Harbor

```sh
# needs docker, uv and a Claude subscription token
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:harbor
pnpm --filter @intentic/sandbox bench:harbor --report <prefix>
```

`--suite` picks the benchmark (`tb21` or `lhtb`), `--tasks all` runs the whole dataset, `--arms` picks who runs. The `freehand` arm also needs `ANTHROPIC_API_KEY`. Results go to `/work/.intentic/records/artifacts/harbor/jobs/`.

The bridge's tests run with `python3 -m unittest discover -s bench/harbor -p 'test_*.py'`.
