# nav

Measures what the code costs an agent to read, in tokens, and checks that a refactor removed no export.

It is offline and repeatable. The `simplify-campaign` skill uses it to judge a round by numbers.

## Rules

- `gate.mjs check` fails when an export from the snapshot is gone, or a frozen file (SQL, migrations, locales, schemas, contracts) changed. Moving an export is fine.
- Take a fresh snapshot for each refactor.
- Compare runs with the same tokenizer, scope and task list; `compare` refuses otherwise.
- Lower is better, except modules and imports, which are expected to rise.

## Commands

```sh
node _tools/nav/run.mjs measure --out /tmp/nav/before.json     # add --in <dir> for a scope
node _tools/nav/gate.mjs snapshot --out /tmp/nav/surface.json
# refactor, then:
node _tools/nav/run.mjs measure --out /tmp/nav/after.json
node _tools/nav/gate.mjs check /tmp/nav/surface.json
node _tools/nav/run.mjs compare /tmp/nav/before.json /tmp/nav/after.json
node _tools/nav/run.mjs targets --top 20                       # files that cost the most
```

## Key files

- [run.mjs](run.mjs): `measure`, `targets`, `compare`, `calibrate`.
- [gate.mjs](gate.mjs): the export and frozen file check.
- [metrics.mjs](metrics.mjs): the numbers.
- [replay.mjs](replay.mjs): fixed lookup tasks, from `sandbox-tasks.json`.
