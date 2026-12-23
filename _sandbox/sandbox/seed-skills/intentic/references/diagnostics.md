# Diagnostics playbook (read-only)

The daemon writes everything down: ask the records instead of re-instrumenting code or reproducing. `ToolSearch`
`+diagnostics` loads the tools. They read `/history/logs`, `/history/activity.jsonl` and the spend ledger over a window
you choose, newest first, and cannot write. The same queries answer from a shell as `diagnostics
errors|timeline|turns|restarts|slow|resources|failures|tools|cache` (`--help` for the flags), for every engine.
`errors --from <ISO> --until <ISO>` reads the lines around a moment you already know.

## Gather

- **Something happened to one conversation** (yours, a subagent, a card) → `agents show <id>`: what it was asked, how
  it ended, its branch and a `now:` block for what holds it. `--transcript` adds the transcript, `--message <n>` one
  message whole. The handle may be a session-id prefix, a terminal log name, a run id or a subagent id. `agents find`
  also searches commands and question cards. Then `mcp__diagnostics__timeline` with its `conversationId`: its log lines,
  activity (turns, dependency checks, CI repairs, refused pushes), its turns, and the boots and machine sleeps in
  between (a `pause` row: the host slept or its clock jumped), oldest first. Use it instead of grepping `/history`.
- **Turns interrupted, a session vanished, the editor reconnected** → `mcp__diagnostics__restarts`: each boot, whether
  the run before stopped cleanly or was killed, on which signal, and who asked.
- **A turn failed, died, or answered with the wrong provider's error** → `mcp__diagnostics__turns` (`only: "failed"`
  or a `conversationId`): the model, the error code, the provider's own sentence.
- **A turn changed code and ran no check after its last edit, or its last check failed** → `mcp__diagnostics__turns`
  with `only: "unproven"`. Whether main passes is CI's answer: the Inbox's CI rows, which open Pipelines with main's
  fix agent (`checks-and-ci.md`).
- **A command keeps failing for agents** (a missing tool, a script needing a variable, an unreachable host) →
  `diagnostics failures` (shell only): every failed agent command of the last month, grouped by program and error,
  each `ongoing`, `stopped` (since run clean in two other conversations) or `quiet`, with what the agent ran instead.
  `--conversation <id>` lists one conversation's one by one.
- **A turn opened with a large context before anyone typed** → `mcp__diagnostics__tools` (or `diagnostics tools
  [--conversation <id>]`): each MCP server's tool definitions' cost on that conversation's latest turn, heaviest first.
- **A conversation keeps paying to write its prompt cache** → `diagnostics cache [--conversation <id>]` (shell only):
  each request the privacy gateway forwarded, as `extends`, `expired`, `mutated` (naming the first block that differs)
  or `new`, with the mutations that cost the most. It sees every turn on a stored Claude account, and every other one
  while the shield masks or reports.
- **Something errored in the daemon** (an automation, a sync, a land, a refused provider) → `mcp__diagnostics__errors`
  (`sinceMinutes`, `contains` a conversation id, route or code, `level`). Matches come grouped with a count and
  first/last time. `group: false` lists every line, `stacks: true` adds stacks.
- **The editor white-screened, stalled or felt slow** → `mcp__diagnostics__errors` with `source: "browser"`.
- **The editor names a route or field it lacks, or a panel is blank** → the daemon may be older than the app
  (`sandbox-behind-app.md`).
- **Work felt slow** → `mcp__diagnostics__slow` (`op: "git.run"` for one op, `"git."` for all under it,
  `groupBy: "op+path"`), with p50, p95, max and the machine's load at the worst, which separates a regression from a
  busy machine. Those are spans over budget. `source: "rollups"` gives every span's count and percentiles over up to
  two weeks.
- **Out of memory, a killed process, a stalling event loop** → `mcp__diagnostics__resources` with a field:
  `system.cgroup.event_oom_kill`, `processes.byRole.toolchain.rssBytes` (also browser, agentRuntime, localModel,
  container, terminal, languageServer, git, extension), `window.eventLoop.delayP99Ms`, `daemon.memory.rssBytes`,
  `system.pressure.memory.some`, `system.loadAverage`. A path naming a list (`processes.top`) answers its newest
  value.
- **Output the filter elided** → the footer names the command: `retrieve-output /history/logs/raw-output/<log>
  [pattern]`.

Every answer names the file and window it searched and how far back the file reaches. An empty answer before the
oldest line kept says nothing about that time.

## Another sandbox's records

A bug the owner met in ANOTHER of their sandboxes is read from here, never by `docker exec` into its container:

- **From a contact that grants its records.** That sandbox's owner turns on the records grant for this sandbox (on the
  contact, in their Messages ▸ Contacts). `contacts` says which do. Then `agents ls|find|show|bundle … --on <contact>`
  and `diagnostics … --on <contact>` read its conversations, transcripts, log and diagnostics as its own agents would,
  starting nothing and changing nothing. Each read is logged there, and private conversations stay sealed. No contact
  yet: `contacts add <sandbox>` for one of the owner's own.
- **On one of the owner's computers.** When it runs on a connected device, `mcp__devices__inspect_sandbox` runs its
  `agents` and `diagnostics` read-only (`{device, slug, command: "agents", args: ["show", "<id>", "--transcript"]}`),
  no contact needed. `list_sandboxes` names the slugs.
- **From a file.** `agents bundle <id> --out <file>` there, or the editor's "Download debug bundle", puts its show,
  record, timeline, turns, log errors, restarts and the editor's reports in one JSON file the owner attaches here.

## Reading the files yourself

```
/history/logs/        daemon.log (+ .1), perf.jsonl (slow spans), perf-rollups.jsonl (every span, ten-minute
                      histograms), restarts.jsonl, resource-metrics.jsonl, heap-holders.jsonl (what the daemon's heap
                      holds, hourly, by the code that allocated it), client.jsonl (the editor's own reports),
                      filter-stats.jsonl, command-runs.jsonl (failed commands, a month), prompt-cache.jsonl,
                      raw-output/ (a filtered call's whole output), terminals/ (every pane's lossless log)
/history/activity.jsonl                              turns, CI repairs, refused pushes
/history/conversations/<id>/transcript.jsonl.zst     a conversation's transcript
```

Log lines are pino JSON: `time`, `level` (a label), `message` (not `msg`), `ctx.conversationId`, `ctx.requestId`,
`err`, so `jq -r .message`. Read transcripts with `zstd -dc`, never node's `zstdDecompressSync`.

## Report

Nothing here changes anything. Give the findings in causal order with the evidence line for each. Name the first
failure at an owner boundary as such (a refused token, a spent allowance, an outage, a withheld tool). Then the next
action, split into what you can fix in the workspace and what is the owner's (a setting, a connection, a rebuild, a
restart from the host). Say plainly that nothing was changed.
