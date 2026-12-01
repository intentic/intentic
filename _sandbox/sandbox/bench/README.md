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

## ADEMark: Intentic beside the ADEs it is compared with

[ADEMark](https://github.com/zqkra/ademark) is an open benchmark of agentic development environments. Its v1 measured 15 desktop apps against Claude Code alone on one Mac. `bench:ademark` (`ademark/`) runs the parts of it that do not depend on that Mac, for Intentic as shipped and for Claude Code alone on this machine. It uses ADEMark's own prompts, arena, capture addon and token-scoring code, from a pinned commit, so the counts line up with theirs:

- **B1 to B4, tokens.** What a "hi" and one read-only prompt cost, split into fresh input, cache write, cache read, output and side calls (titles and the like). Also what the first request is made of (system prompt, tools, MCP tools, injected text), and whether the repository's `AGENTS.md` reaches the agent and is obeyed.
- **C1, the orchestrated build.** Four work items in parallel, merged into main, graded by hidden tests, plus the one-agent baseline (C1-solo, Claude Code only). ADEMark keeps its hidden tests private, so `ademark/c1-tests/` is our own suite, written from their published description of each group. A C1 result from here is ours, not theirs.

The arms:

- **intentic.** A throwaway container from the sandbox image, with no account and no skills or devices added. It is driven through the daemon's `POST /agent` and `/agent/attach`, with the body the editor sends for a new chat. The arena is the workspace root, the way a folder opened in the desktop app is. The container gets the canonical run's capabilities and fresh volumes for `/work`, `/history` and `/var/lib/docker`.
  - The volumes matter. Without them, a turn's checkout can't be mounted at `/work`, and its tools name the conversation's own path. Every new chat then misses the prompt cache, and a "hi" cost $0.26 instead of $0.01.
- **bare-\<version\>.** Claude Code alone, interactive in tmux, as an ordinary user. ADEMark's control is interactive Claude Code, and `--dangerously-skip-permissions` refuses root. Run it once at the version the image bundles, which isolates Intentic's own layer, and once at ADEMark's 2.1.303.

Every model request either arm sends goes through a mitmproxy sidecar running ADEMark's `bench/capture/addon.py`. The only change is that it reads Linux's monotonic clock instead of macOS's. Both arms run on Opus 5.5 at high effort, which is ADEMark's pin.

Comparing results with ADEMark's:

- **Absolute counts differ between their Mac and here.** Claude Code turns some tools on per account, and its prompt describes the platform. So the report shows Intentic as a ratio to the Bare CLI measured here, and that ratio applied to ADEMark's Bare CLI. That is how ADEMark presents every app.
- **The main thread is found differently for Intentic.** ADEMark's classifier finds a prompt wrapped in an app's own text only through Claude Code's `cc_turn_origin` header marker. The Agent SDK leaves that marker out when the app sets its own system prompt. When a capture has neither the marker nor the prompt on its own, `score.ts` applies their rule without the marker. Each repetition this affects says so in its notes.
- **Intentic's C1 work is landed before grading.** A conversation cannot merge into main itself; its work lands when a person presses Land. So the bench presses Land, then grades main.

```sh
# needs docker and a Claude subscription token (claude setup-token prints one)
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332,bare-2.1.303 --tests B1,B3 --reps 3
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests C1,C1-solo --reps 1
```

`--reps` repeats C1 as well as B1 and B3, each C1 run on a fresh container. C1 varies a lot from run to run (7 to 13 minutes for the same build), so compare medians of three, not single runs.

To measure this checkout rather than the published image, run the Intentic arm on its own build, the way a dev sandbox does (`dev-overlay.ts`):

```sh
pnpm exec turbo run build --filter=@intentic/sandbox...      # from the repository root
bun bench/ademark/ademark-bench.ts --snapshot-dev /tmp/dists/after --extensions network
CLAUDE_CODE_OAUTH_TOKEN=… bun bench/ademark/ademark-bench.ts --arms intentic --tests B1,B3 --dev /tmp/dists/after --settings toolHotSetHoldout=0
```

- `--snapshot-dev <dir>` copies what `scripts/dev-mounts.mjs` would mount into `<dir>`, so a later build can't change what a run measures:
  - every baked package's `dist`,
  - the `src/*.mjs` of a package that exports source (`@intentic/constants`),
  - the manifests `dev-heal-manifests.mjs` reads.
- `--extensions` adds named built-in extensions' builds to the snapshot.
- `--dev <dir>` copies a snapshot into the created container before it starts.
- `--settings key=value` pins sandbox settings before the first turn. For example, `toolHotSetHoldout=0` puts every conversation in the hot-set arm.

Receipts go to `/work/.intentic/records/artifacts/ademark/<run>/`: each repetition's capture and request bodies, `rows.jsonl`, `manifest.json` and `report.md`. The manifest records the image digest, the CLI versions and the handoff-code seed. The bench runs on bun, because ADEMark's modules read `import.meta.dir`. The C1 groups themselves run under `node --test`, as ADEMark grades them.
