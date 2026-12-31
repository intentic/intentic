# Debugging the daemon

Where to look when a running daemon misbehaves.

## First checks

- In the container, `curl -s localhost:8787/health` answers even during boot. It lists every boot step and whether the platform was reached.
- On the host, `ic sandbox doctor` walks the connection chain and names the broken link.
- `docker logs` shows the daemon's and netd's output. A daemon that refuses its settings exits with code 78. A failed boot writes `/history/boot-failure.json`.

## Logs

Files are under `/history/logs`; [log-files.ts](../src/logs/log-files.ts) owns the layout and how long they are kept.

| File | What it records |
| --- | --- |
| `daemon.log` | The daemon's log lines (`message`, not `msg`); an `event loop stalled` line names the code or the file it stood still in (`caught`) |
| `perf.jsonl` | Only operations slower than their budget |
| `perf-rollups.jsonl` | Every operation, summed per 10 minutes |
| `client.jsonl` | Errors and stalls reported by browsers |
| `resource-metrics.jsonl` | Memory and CPU, one sample a minute |
| `restarts.jsonl` | Each boot and why the run before ended |
| `raw-output/` | Whole output of shortened commands (`retrieve-output <file>`) |
| `terminals/` | Terminal captures |

Agents read these with the `diagnostics` tools ([diagnostics-tools.ts](../src/logs/diagnostics-tools.ts)).

## State on disk

- `/history`: `conversations.db`, `conversations/`, `worktrees/`, `gits/` (git folders), `scopes/` (workspace snapshots).
- A damaged database is set aside as `conversations.db.corrupt-<ms>`, never deleted.
- A transcript is a zstd log with one frame per turn. Read it with `zstd -dc` or `agents show <id> --transcript`. A single `zstdDecompressSync` call returns nothing.
- `/work/.intentic`: `config/`, `records/` and `secrets/`.
