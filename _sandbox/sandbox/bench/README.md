# Benches

Measurements of how the daemon's agents work, run by hand from `_sandbox/sandbox` with `pnpm --filter @intentic/sandbox bench:<name>`; each script's header says what it measures and which flags it takes.

## Browser and computer use

Three parts, so a change to the browser tools can be measured before and after instead of tuned by hand.

**What agents' calls did** (`bench:browser-corpus`, `browser-corpus.ts`). Reads Claude Code transcripts (the sandbox's own by default, through `~/.claude/projects`) for every call to `mcp__web__`, `mcp__browser__`, `mcp__desktop__`, `mcp__chrome__` and the screen and browser tools of `mcp__devices__`. It reports calls, failure rates and answer sizes per tool (characters, and tokens with images counted at what the API bills), and sorts each failure into a class (`browser-failures.ts`: not-found, ambiguous, stale, covered, timeout, script-error and the rest). `--replay` sends every failed input again through today's browser router, to a stand-in backend that only echoes it, and checks what arrives against today's tool schemas (`browser-replay.ts`). A schema change or a new input repair then shows up as fewer rejected calls. `--all` replays every recorded call, so a schema change that breaks inputs agents send often shows up too. `--failures <file>` writes each failed call as JSONL.

```sh
pnpm --filter @intentic/sandbox bench:browser-corpus --replay
pnpm --filter @intentic/sandbox bench:browser-corpus /path/to/.claude/projects --json
```

**The fixture site** (`browser-fixture-tasks.ts`, `browser-fixture-site.ts`). Eleven small pages, each a case browser agents get wrong: a login form, a button under a cookie banner, a canvas target that only a coordinate click reaches, one fact on a 600-paragraph page, a form in a cross-origin iframe, controls in nested shadow roots, a custom combobox, a file upload behind a styled drop zone, a link that opens a new tab, a feed that loads on scroll, and a date picker with a read-only field. They are served over http on 127.0.0.1 (the browser tools refuse `file://`). Each page reports to the server, which checks the report and keeps a record. A task is solved when that record holds an accepted report, so grading never reads the agent's own account. A click counts only when the browser marks it trusted, so a script's `element.click()` does not complete a task.

**What the tools cost, with no model** (`bench:browser-cost`, `browser-cost.ts`). Plays a reference solution for every task (`browser-scripts.ts`) through the real router and @playwright/mcp backend in this process. It records each answer's characters and estimated tokens and whether the site accepted the task. It is deterministic and spends no model allowance, so run it before and after a tool change and compare. Scripts ask a toolset to look, click or type. `today` maps those onto the tools as they ship; a toolset for newer tools or options is one more entry in `TOOLSETS`, and `--toolset <name>` runs every script on it.

```sh
pnpm --filter @intentic/sandbox bench:browser-cost
pnpm --filter @intentic/sandbox bench:browser-cost --tasks canvas,long-page --json /tmp/cost.json
```

**What a real agent does** (`bench:agents`). Every fixture task is also an agent-bench task, `browser:<id>`. The turn gets the `web` browser as a turn mount does, the router behind an HTTP door, and is graded by the site's record. The run table adds `tfail`, the tool calls that failed. This spends model allowance and needs `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`.

```sh
pnpm --filter @intentic/sandbox bench:agents --tasks browser:covered,browser:canvas --arms solo --runs 1
```

The cost runner and the agent tasks need the sandbox's Chromium, and Xvfb for a headed window (without it the browser runs headless). The agent bench also needs `@intentic/lsp` built (`pnpm --filter @intentic/lsp build`), which the harness imports.
