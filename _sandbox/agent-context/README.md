# agent-context

What a coding agent is told as a session opens, and the per-session readings that show whether it helped, read by the sandbox daemon and its benches.

```mermaid
flowchart LR
    tree["Project tree<br/>and its git history"] --> map(["workspace-map"])
    map --> daemon["Sandbox daemon<br/>turn composition"]
    frames["Daemon frames"] --> metrics(["turn-metrics"])
    transcripts["Claude Code transcripts"] --> reader(["claude-transcript"]) --> metrics
    metrics --> stats(["arm-stats"])
    stats --> savings["Savings route"]
```

- Runtime-neutral on purpose: nothing here knows the daemon's event shapes, settings or state paths. The daemon adapts
  its frames onto `createTurnMetrics`, and the benches do the same from `~/.claude/projects` transcripts.
- `workspace-map` recomputes a project's areas from the filesystem every time (1,400-character ceiling): every area
  by size with its languages, the biggest opened up, and each one's purpose (a README's or manifest's first sentence,
  markup stripped and cut at a clause). The daemon measures it against no map at all.
  - 2026-10-12: a `compact` form (the areas recent commits touched, the rest by name, and the folders three weeks of
    commits landed in) ran against this one for six days and was removed. On 101 against 107 opening turns it changed
    nothing measurable: opening listings 0.13 against 0.15, calls before the edited file 39.3 against 28.6 (+37% ±55,
    leaning the full map's way). Its one gain was 1,600 fewer characters, under 500 tokens once per conversation.
    Before it, the map-or-none comparison (2026-09-05 to 10-06, 826 against 242 opening turns) measured −47% (±20)
    opening listings and −18% (±18) calls before the edited file, which is what the daemon measures again now.
  - 2026-10-13: the first day of measuring the map against none again read 84 calls before the edited file with the
    map against 52 without, on 16 against 19 opening turns. Three first turns that fanned out to subagents carried it:
    their researchers' calls counted as the main agent's, so one read 999 where its own agent took 97. Across the
    ledger, the 7% of first turns that fan out held 83% of that reading's spread. Readings now come off the main agent's
    calls alone, a child another conversation spawned gets no map and no arm (201 of 213 such children opened on a
    brief that already named file paths, and 60 had drawn the other arm from their parent), and the headline is the
    share of opening turns that listed directories, where the mean count read "0.4 against 0.3". The comparison
    restarted under a new cohort for it.
- 2026-11-06: `field-notes`, a ranked brief on this place's traps sent with every turn, was removed. Against a held-out
  half it moved nothing measurable across two revisions of the brief (failed calls 1.1 against 1.2 ±23% on 139 against
  161 conversations, 1.9 against 1.7 ±16% on 251 against 259; calls before the edited file and cost per turn level too),
  while every model call carried its ~950 tokens.
- `experiments` draws a conversation's arm from a salted hash of its id, `turn-metrics` scores one turn's tool calls
  (searches, orientation listings, calls before the edited file, failures) off the main agent's calls, counting a
  subagent's toward the turn and reading nothing off them, and `arm-stats` compares the two arms of each mechanism with
  a Welch margin that withholds a delta until it is real. Beside the current cohort it carries the latest earlier one
  that reached an answer, so a restarted comparison does not wipe a finding off the screen while it is early. Where a
  spawned child takes its root's arm, the root and its children are one sample (2026-12-09: counted apart, 44% of the
  on-demand guidance's conversations were children, 64 against 21 by arm under roots split 50 against 50).
  Cold session trimming compares opening prompt tokens and failed calls on eligible follow-ups, grouped by conversation.
- `capability-use` says which rarely used capabilities a turn reached for (the browsers, the desktop, an attached app,
  the daemon's records, the terminal hand-off, the owner's computers, their own browser, their sound, their cameras),
  by MCP server, a command's head and the ToolSearch queries naming their tools, with each one's calls, failed calls and
  lookups before its first call that worked. The on-demand guidance is read on it over the conversations that used one
  (2026-12-04): calls before the edited file, its first reading, measured the task mix, since those paragraphs are about
  capabilities a coding turn never touches. Its saving is read on a conversation's first request (2026-12-09): averaged
  over every turn's opening prompt it read -10.5% ±22.7%, mostly how long each conversation ran, and on the first
  request -8.1% ±4.1%.
- `claude-transcript` reads a Claude Code session, subagents included, into the same turns and calls, so the
  sandbox's benches and its live readings count identically. Which user line a person wrote (a prompt, a slash
  command, or a compaction summary, an interruption, a harness line) is `transcript-lines`' `promptOf`; a turn starts
  at a typed prompt or a slash command, including a prompt that carried only images.
- `guidance` holds working-guidance paragraphs the daemon's guidance registry takes word for word.

## Key files

- [src/workspace-map.ts](src/workspace-map.ts) — the project map: area discovery, purposes, and the budgeted render.
- [src/turn-metrics.ts](src/turn-metrics.ts) — the per-turn call ledger every reading is taken from.
- [src/capability-use.ts](src/capability-use.ts) — which rarely used capabilities a turn reached for, and what each cost.
- [src/arm-stats.ts](src/arm-stats.ts) — which readings judge which mechanism, and the two-arm arithmetic.
- [src/claude-transcript.ts](src/claude-transcript.ts) — Claude Code session files as turns of tool calls.
- [src/transcript-lines.ts](src/transcript-lines.ts) — which user line of a transcript a person wrote.
- [src/tool-calls.ts](src/tool-calls.ts) — display names, tool kinds, and the search, listing and file-work predicates.

## Commands

```sh
pnpm --filter @intentic/agent-context test
```
