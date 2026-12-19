# ADEMark-method results

The runs behind [intentic.dev/benchmarks](https://intentic.dev/benchmarks/), as `bench:ademark` wrote them, and the ADEMark v1 figures they are placed among.

These are our own runs of ADEMark's prompts, arena, capture addon and scoring code ([../../README.md](../../README.md#ademark-intentic-beside-the-ades-it-is-compared-with) says how the bench works). ADEMark has not run or verified them, and Intentic is not in ADEMark's field: v1 admits only macOS desktop apps.

## The runs

| Folder | What it measured | Intentic build | Repetitions |
| --- | --- | --- | --- |
| `runs/2026-11-30-tokens-1.436.0` | B1 ("hi") and B3 (one read-only prompt), with Claude Code alone at 2.1.332 (the version Intentic runs) and 2.1.303 (ADEMark's control) | 1.436.0, the published `ghcr.io/intentic/sandbox:stable` image | 3 per arm and test |
| `runs/2026-11-30-tokens-1.436.0-volumes` | B1 and B3, Intentic only, after the fix below | 1.436.0 | 3 per test |
| `runs/2026-12-01-tokens-main` | B1 and B3 | main, at the change that landed as `13b1cb5` | 3 per test |
| `runs/2026-12-01-c1-main` | C1, the orchestrated build | main, at `13b1cb5` | 5 |
| `runs/2026-11-30-c1-claude-code-1-run`, `runs/2026-11-30-c1-claude-code-2-runs`, `runs/2026-12-01-c1-claude-code-2-runs` | C1 for Claude Code alone, 2.1.332 | none | 1, 2 and 2 |
| `runs/2026-12-08-c1-effort` | C1, the orchestrated build, after children took their lead's effort and spawns could quote the task | main at `fbb2650` (measured from its dists before it landed) | 3 |
| `runs/2026-12-08-c1-claude-code-3-runs` | C1 for Claude Code alone, 2.1.332, each run interleaved with one of `2026-12-08-c1-effort`'s | none | 3 |

Every repetition each run made is here. The Intentic arm of `2026-11-30-tokens-1.436.0` ran without the fresh volumes the bench now gives its container (`../../README.md`, "The volumes matter"), so every new chat missed the prompt cache: a "hi" cost $0.26 instead of $0.01. Its rows stay as recorded. The site takes Claude Code alone from that run and Intentic 1.436.0 from `2026-11-30-tokens-1.436.0-volumes`, measured after the fix.

Two things about the main build:

- Its `manifest.json` names a local folder under `dev`: the dists of the checkout that landed as `13b1cb5`, copied into the published image's container (`--dev`, see the bench README).
- It ran with `toolHotSetHoldout` and `guidanceOnDemandHoldout` at 0, which puts every conversation into both experiments: tools loaded when a turn needs them, and guidance read on demand. In normal use each experiment covers half of conversations.

The site quotes C1 from `2026-12-08-c1-effort`, beside all eight Claude Code runs. Until that build, a subagent whose spawn named no effort ran at extra-high while the lead ran at high, ADEMark's pin, which made `2026-12-01-c1-main` slower and dearer than Claude Code alone; it stays here as recorded. The 8 December runs:

- Each repetition ran in a bench invocation of its own, alternating with Claude Code alone, so both arms met the same load. The machine was short of memory that day, and in one intentic run the sandbox held the children about 20 s before they started.
- Its `manifest.json` lists every repetition's seed and handoff codes under `repetitions`, and names the local folder of dists under `dev`, as `2026-12-01-c1-main` does.
- Every experiment's holdout was at 0, which the bench now sets for every run.

## What a run folder holds

- `manifest.json`: the ADEMark commit, the image and its digest, the seed that regenerates the C1 handoff codes, and the repetitions.
- `rows.jsonl`: one line per repetition with its token split (fresh input, cache write, cache read, output, side calls), dollars at ADEMark's prices, whether `AGENTS.md` reached the agent and was obeyed, what the first request is made of (B1), and the C1 grade.
- `report.md`: the bench's own tables for that run.
- `<arm>/<test>-<n>.capture.jsonl`: one line per model request, with the model, the token counts and the timestamps of the request and of every streamed chunk. Tokens and dollars can be added up again from it.
- `<arm>/C1*.grade.json`: the output of every test group the C1 grade ran.

The bench writes a repetition's files into a folder of their own (`<arm>/<test>-<n>/capture.jsonl`); here each one's folder name is the start of its file name instead, so no two sibling folders differ by one character. The files' contents are unchanged.

The request bodies are left out. They carry the account's identifiers, and ADEMark publishes no network captures for the same reason.

## Reading C1

- C1 is graded by our own tests (`../c1-tests/`), written from ADEMark's description of each group, because ADEMark keeps its hidden tests private. A C1 result here cannot be compared with ADEMark's C1 results.
- A run's time is the span of its `capture.jsonl`: first request to last streamed token (`captureSpanMs` in `../score.ts`). `2026-11-30-c1-claude-code-1-run` was recorded before the bench measured time that way, so its `rows.jsonl` says 468.6 s, the turn's own time, which includes the 60 s quiet wait. Its capture spans 408.8 s, which is the figure the site uses.
- The same run's `C1-solo` row is not used. That repetition ran in the container C1 had just finished in and found the work already merged, so its capture is left out.

## ademark-v1.json

ADEMark's published v1 figures for B1 and B3, copied unchanged from `site/src/data/results.json` at commit `c0396602` of [zqkra/ademark](https://github.com/zqkra/ademark): the Bare CLI (Claude Code alone, ADEMark's control) and every ADE with a Track B result, the same set ademark.dev shows. The data is © ADEMark, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from run `control-2026-11-10T08-31-19Z`, published 12 November 2026 at [ademark.dev](https://ademark.dev). The ADEMark name is used here only to say whose method and data these are.

## Placing Intentic among ADEMark's figures

Token counts differ between ADEMark's Mac and this bench's Linux container, for Claude Code alone too. So the site shows Intentic's median as a ratio to Claude Code alone measured here, multiplied by ADEMark's Bare CLI median: the way ADEMark itself shows every app beside its control.

- The ratio's main figure uses Claude Code 2.1.332, the version Intentic runs, so it isolates what Intentic adds.
- The range's other end uses 2.1.303, the version ADEMark's control ran, which corrects for the machine alone.

## Re-running

```sh
# needs docker and a Claude subscription token (claude setup-token prints one)
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332,bare-2.1.303 --tests B1,B3 --reps 3
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests C1 --reps 5
```

The bench holds every experiment at a holdout of 0, which is how the main build ran; on a build before 2026-12-19, add `--settings toolHotSetHoldout=0,guidanceOnDemandHoldout=0` to do the same.
