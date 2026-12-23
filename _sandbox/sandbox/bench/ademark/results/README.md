# ADEMark-method results

The runs behind [intentic.dev/benchmarks](https://intentic.dev/benchmarks/), as `bench:ademark` wrote them ([how the bench works](../../README.md)). These are our own runs; ADEMark has not run or verified them.

Each folder under `runs/` holds:

- `manifest.json`: the image, the ADEMark commit, the seed and the repetitions.
- `rows.jsonl`: tokens, dollars and the grade for each repetition.
- `report.md`: the run's tables.
- `<arm>/<test>-<n>.capture.jsonl`: one line per model request. Request bodies are left out because they carry account identifiers.

The site picks which runs it quotes with `BENCH_RUNS`.

## Reading them

- C1 is graded by our own tests (`../c1-tests/`), so it cannot be compared with ADEMark's C1.
- `runs/2026-11-30-tokens-1.436.0`: the intentic arm ran without fresh volumes and missed the prompt cache. The site takes only Claude Code from it.
- `runs/2026-11-30-c1-claude-code-1-run`: its `rows.jsonl` time includes a 60 s wait, so use the capture's span. Its `C1-solo` row is not used.

## ademark-v1.json

ADEMark's published v1 figures, copied unchanged from [zqkra/ademark](https://github.com/zqkra/ademark) at commit `c0396602`. The data is © ADEMark, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), from run `control-2026-11-10T08-31-19Z` at [ademark.dev](https://ademark.dev). The ADEMark name is used only to say whose method and data these are.
