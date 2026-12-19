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

## Trimming a cold session

`bench:trim` (`trim-bench.ts`) measures what a cold trim keeps (`src/agent/providers/claude/claude-session-trim.ts`)
against the rule before 2026-12-03, over the sandbox's own Claude Code sessions, frozen ones included. It cuts each
session where a cold trim would find it, before a person's message once the context is over 100,000 tokens, and
reports results cleared, characters and estimated tokens kept, the guidance and named-file results the old rule
stubbed, and the old rule's lossy supersedes. It also sweeps the reference window and an Edit superseding a Read. It
spends no model allowance.

```sh
pnpm --filter @intentic/sandbox bench:trim --sessions 300 --cuts 3 --json /tmp/trim.json
```

## ADEMark: Intentic beside the ADEs it is compared with

[ADEMark](https://github.com/zqkra/ademark) is an open benchmark of agentic development environments. Its v1 measured 15 desktop apps against Claude Code alone on one Mac. `bench:ademark` (`ademark/`) runs the parts of it that do not depend on that Mac, for Intentic as shipped and for Claude Code alone on this machine. It uses ADEMark's own prompts, arena, capture addon and token-scoring code, from a pinned commit, so the counts line up with theirs:

- **B1 to B4, tokens.** What a "hi" and one read-only prompt cost, split into fresh input, cache write, cache read, output and side calls (titles and the like). Also what the first request is made of (system prompt, tools, MCP tools, injected text), and whether the repository's `AGENTS.md` reaches the agent and is obeyed.
- **C1, the orchestrated build.** Four work items in parallel, merged into main, graded by hidden tests, plus the one-agent baseline (C1-solo, Claude Code only). ADEMark keeps its hidden tests private, so `ademark/c1-tests/` is our own suite, written from their published description of each group. A C1 result from here is ours, not theirs.

The arms:

- **intentic.** A throwaway container from the sandbox image, with no account and no skills or devices added. It is driven through the daemon's `POST /agent` and `/agent/attach`, with the body the editor sends for a new chat. The arena is the workspace root, the way a folder opened in the desktop app is. The container gets the canonical run's capabilities and fresh volumes for `/work`, `/history` and `/var/lib/docker`. Every per-conversation A/B experiment is held at its switch: each `…Holdout` setting is set to 0 before the first turn, so every conversation runs the one configuration the switches name. Left alone, each run is a new conversation drawn into a random mix of arms (`intentic-box.ts` `heldAtSwitch`; six LHTB trials on 2026-12-02 ran at least three different system prompts).
  - The volumes matter. Without them, a turn's checkout can't be mounted at `/work`. Until 2026-12-15 the code tool's description then named the conversation's own path, so every new chat missed the prompt cache, and a "hi" cost $0.26 instead of $0.01. It now names the workspace without its path (`src/execution/js-tool.ts`).
  - So does AppArmor. Docker's default profile refuses every mount, `CAP_SYS_ADMIN` or not. On a host that enforces it (Debian, Ubuntu), the daemon's isolation probe failed and the checkout stayed off `/work` despite the volumes. The box runs with `--security-opt apparmor=unconfined` (`boxCreateArgs`). On z440 on 2026-12-15 this cut the full-guidance arm's cost on six short TB 2.1 tasks from $1.59 to $0.96, because conversations after the first read the opening's shared part from the cache.
- **bare-\<version\>.** Claude Code alone, interactive in tmux, as an ordinary user. ADEMark's control is interactive Claude Code, and `--dangerously-skip-permissions` refuses root. Run it once at the version the image bundles, which isolates Intentic's own layer, and once at ADEMark's 2.1.303.

Every model request either arm sends goes through a mitmproxy sidecar running ADEMark's `bench/capture/addon.py`. The only change is that it reads Linux's monotonic clock instead of macOS's. Both arms run on Opus 5.5 at high effort, which is ADEMark's pin. Intentic's children run at it too: a spawn that names no effort takes its parent's. Before 2026-12-08 they ran at extra-high whatever the lead ran at, which is most of why the 1 December C1 run was slower and dearer than Claude Code's.

Comparing results with ADEMark's:

- **Absolute counts differ between their Mac and here.** Claude Code turns some tools on per account, and its prompt describes the platform. So the report shows Intentic as a ratio to the Bare CLI measured here, and that ratio applied to ADEMark's Bare CLI. That is how ADEMark presents every app.
- **The main thread is found differently for Intentic.** ADEMark's classifier finds a prompt wrapped in an app's own text only through Claude Code's `cc_turn_origin` header marker. The Agent SDK leaves that marker out when the app sets its own system prompt. When a capture has neither the marker nor the prompt on its own, `score.ts` applies their rule without the marker. Each repetition this affects says so in its notes.
- **Intentic's C1 work is landed before grading.** A conversation cannot merge into main itself; its work lands when a person presses Land. So the bench presses Land, then grades main.

```sh
# needs docker and a Claude subscription token (claude setup-token prints one)
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332,bare-2.1.303 --tests B1,B3 --reps 3
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests C1,C1-solo --reps 1
```

The runs intentic.dev/benchmarks quotes are published in `ademark/results/`, as the bench wrote them, with ADEMark's v1 figures they are placed among; its README says which run backs which figure.

`--reps` repeats C1 as well as B1 and B3, each C1 run on a fresh container. C1 varies a lot from run to run (7 to 13 minutes for the same build), so compare medians of three, not single runs.

To measure this checkout rather than the published image, run the Intentic arm on its own build, the way a dev sandbox does (`dev-overlay.ts`):

```sh
pnpm exec turbo run build --filter=@intentic/sandbox...      # from the repository root
bun bench/ademark/ademark-bench.ts --snapshot-dev /tmp/dists/after --extensions network
CLAUDE_CODE_OAUTH_TOKEN=… bun bench/ademark/ademark-bench.ts --arms intentic --tests B1,B3 --dev /tmp/dists/after --settings toolHotSetHoldout=1
```

- `--snapshot-dev <dir>` copies what `scripts/dev-mounts.mjs` would mount into `<dir>`, so a later build can't change what a run measures:
  - every baked package's `dist`,
  - the `src/*.mjs` of a package that exports source (`@intentic/constants`),
  - the manifests `dev-heal-manifests.mjs` reads.
- `--extensions` adds named built-in extensions' builds to the snapshot.
- `--dev <dir>` copies a snapshot into the created container before it starts.
- `--settings key=value` pins sandbox settings before the first turn; a key the sandbox has no setting for is refused, not dropped. The experiments are the engine's and are no settings (`src/agent/run/decide/experiments.ts`): the box holds each at a holdout of 0, which puts every conversation in its treatment. To measure one, set its holdout back: `toolHotSetHoldout=1` puts every conversation in the hot-set experiment's control group, and `outputHoldout=0.1` leaves a tenth of commands' output untrimmed. They reach the daemon as `INTENTIC_EXPERIMENT_HOLDOUTS`, which a run of the daemon outside a box can set the same way.

Receipts go to `/work/.intentic/records/artifacts/ademark/<run>/`: each repetition's capture and request bodies, `rows.jsonl`, `manifest.json` and `report.md`. The manifest records the image digest, the CLI versions and the handoff-code seed. The bench runs on bun, because ADEMark's modules read `import.meta.dir`. The C1 groups themselves run under `node --test`, as ADEMark grades them.

## Harbor: Intentic on Terminal-Bench and the other Harbor datasets

[Harbor](https://harborframework.com) runs an agent on a benchmark's tasks, each in a container of its own, and grades what the container holds afterwards. Terminal-Bench 2.1, Long-Horizon Terminal-Bench, SWE-bench and most of the datasets on Harbor Hub run on it. `bench:harbor` (`harbor/`) runs Intentic as shipped on them, beside Claude Code alone, so a result says what Intentic adds rather than what the model can do.

Intentic can't be installed into a task's container (the sandbox image is 8 GB and runs a daemon), so it runs as a Harbor *external agent* (`harbor/intentic_harbor/agents.py`):

- **A throwaway box per trial.** The agent boots one from the sandbox image (`intentic-box.ts`, the same box the ADEMark arm runs) in Harbor's setup phase. In the run phase it sends the task as a new chat, the way the editor does, and waits until the turn and every child it started have settled. The task's time limit covers the work and not the boot, as it covers Claude Code's run and not its install.
- **Sent as nobody watching.** A bench run has nobody to answer a card, like a headless `claude -p`, so the turn goes with `unattended: true`. It also goes with `safeguardFallback: true`: when the provider's safety classifier stops it, the CLI's own fallback goes on in the same turn (Opus 5.5 onto Opus 4.8 for a cyber flag), which is what a bare Claude Code does by default. `--ask-on-flag` holds every arm on a flag instead, which is Intentic's default for a chat.
- **The bridge.** The agent reaches the task's container only through `taskenv` (`harbor/taskenv.mjs`), which is on its PATH.
  - `taskenv run` runs a bash script there.
  - `taskenv get` and `taskenv put` copy a file each way.
  - Each call goes over a Unix socket that is mounted into this trial's box and nowhere else, to the trial's bridge (`harbor/intentic_harbor/bridge.py`). The bridge answers with Harbor's own `exec`, `download_file` and `upload_file`.
  - Every call is logged with its duration in the trial's `agent/bridge.jsonl`.
- **What is reported.** Cost, from the daemon, with every child's spend included. Tokens, the messages each model wrote and the times a session's context was compacted, from Claude Code's session logs, read inside the box. Each experiment's switch and holdout as the box ran them, in the trial's `experiments` metadata. The box's transcripts and session logs are copied into the trial's `agent/intentic/`. The box's `~/.claude/projects` is a link into its own workspace, so the copy follows it; copied as a link, it named this sandbox's own sessions.
- **At the time limit.** Harbor cancels an agent that reaches the task's limit and grades the task environment as it stands. Both bridged agents then stop their run and say what it spent before their container goes: `intentic-turn.ts` takes SIGTERM, stops the turn and every child (`/agents/<id>/stop-family`) and reports as it would have at the end; bridged Claude Code is stopped and its usage read from its own stream, once per message. A CLI stopped this way never reports a dollar cost, so the report also gives every trial's spend in input-token equivalents (`src/agent/run/spend/burn-weight.ts`), which it always has.
- **A task without internet.** Harbor gives its own Claude Code the model's API and nothing else there, and turns its WebSearch and WebFetch off. The bridged agents get the same:
  - Their container joins `harbor-egress`, an internal docker network whose only way out is `harbor-egress-proxy` (`harbor/egress-proxy.Dockerfile`), a squid that allows `api.anthropic.com` and refuses and logs everything else. The bench starts both.
  - Claude Code's managed settings (`/etc/claude-code/managed-settings.json`) deny WebSearch and WebFetch, which then aren't offered to the model at all, bypassed permissions included.
  - An Intentic box behind a proxy needs `NODE_USE_ENV_PROXY=1`: Claude Code's model requests go through the daemon's privacy gateway, whose Node fetch ignores the proxy variables without it. Every request came back 502 until it was set. The image's entrypoint sets it whenever a proxy is configured.

The arms all run Opus 5.5 at high effort, at the same time, so they share the machine's load. The Claude Code arms run the Claude Code version the sandbox image bundles (2.1.346 on 2026-12-15), read from the checkout's agent SDK. Each arm and its job config is in `harbor/harbor-arms.ts`.

- **claude-code.** Harbor's own agent, installed in the task's container. Harbor files its cost at the stream's first result, and a run the CLI woke again (a background command's notice, a Monitor) has one result per wake, each the running total, so the report reads the last (`harbor-report.ts`): crack-7z-hash was filed at $0.40 of $0.79.
- **claude-code-bridged.** Claude Code alone (`claude -p` in the ADEMark bench's `bare-cli` image), reaching the task through the same bridge with the same preamble. Its gap to `claude-code` is what working through the bridge costs. On 2026-12-15, video-processing passed 12/15 in the task's container and 11/21 through the bridge.
- **intentic.** Its gap to `claude-code-bridged` is what Intentic's layer adds.
- **freehand.** [FreeHand](https://github.com/microsoft/FreeHand), Microsoft's harness (arXiv 2612.02442), through its own Harbor adapter (`freehand.integrations.harbor:FreehandAgent`) on FreeHand's Anthropic provider. Its gap to `claude-code` is FreeHand against Claude Code, both in the task's container; its gap to `intentic` is FreeHand against Intentic. It runs only when `--arms` names it. `harbor/intentic_harbor/freehand.py` wraps the adapter:
  - FreeHand is installed beside the pinned Harbor at commit `1ac2ba4`, from that commit's archive.
  - The adapter copies FreeHand's runtime into the task's container and runs it there. It uses its benchmark settings: no streaming, no `prompt_cache_key`, and the key from the environment.
  - It needs `ANTHROPIC_API_KEY`. FreeHand's Anthropic provider gives the key to the `anthropic` SDK as an API key, and it has no way to use a subscription's OAuth token, so `CLAUDE_CODE_OAUTH_TOKEN` can't replace it. The bench refuses to start the arm without the key.
  - The runtime is standard-library Python, but its Anthropic provider imports the `anthropic` SDK, and the adapter installs only python3. So the arm installs the SDK on this machine with uv, built for the container's python and platform, pinned to FreeHand's own lockfile. It copies the SDK in beside the runtime, so the task's python never sees it and a task without internet gets it too. The SDK is removed again before the adapter downloads the session, so it stays out of the receipts.
  - The SDK trusts the system's CA store, and some images ship without one (`ubuntu:24.04`, hello-world's image), where every call failed certificate verification. On such an image the runtime gets certifi's bundle as `SSL_CERT_FILE`, and the commands it runs don't see that variable.
  - Harbor 0.27.0 refuses `--ak reasoning_effort` for an agent that doesn't declare it, and the adapter declares nothing, so the arm declares it.
  - On a task without internet, its job config allows `api.anthropic.com` (`extra_allowed_hosts`). Harbor does this for its own agents but not for an imported one.
  - At the time limit, the runtime and every command it started are killed before the adapter collects the session. Otherwise the agent would keep working while the verifier grades.
  - The model's status line shows cost at the adapter's flat prices ($10 / $1 / $50 per million input / cached / output tokens). The report shows the same tokens at the list price in FreeHand's own price table, so the cost compares with the other arms. The flat figure stays in the trial's metadata.
  - Its session folder (`journal.jsonl`, `transcript.json`, `meta.json`, the full tool outputs) is copied to the trial's `agent/harness/`. FreeHand prunes its context by having the model edit `transcript.json`. The report counts those edits from the journal, in the compactions row.

```sh
# needs docker, uv and a Claude subscription token (claude setup-token prints one)
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:harbor                 # the pilot: 10 TB 2.1 tasks x 3 arms
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:harbor --arms intentic --tasks fix-git --trials 3
pnpm --filter @intentic/sandbox bench:harbor --report tb21-pilot-2026-12-01             # the table again, from the receipts
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:harbor --suite lhtb --arms intentic,claude-code-bridged   # the LHTB pilot
CLAUDE_CODE_OAUTH_TOKEN=… ANTHROPIC_API_KEY=… pnpm --filter @intentic/sandbox bench:harbor --arms claude-code,intentic,freehand   # beside FreeHand
pnpm --filter @intentic/sandbox bench:harbor --report tb21-pilot-2026-12-07 --arms claude-code,intentic,freehand   # its table; --arms picks the columns
CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:harbor --arms intentic --settings guidanceLean=false --prefix tb21-pilot-2026-12-15-full   # one arm with a setting pinned
pnpm --filter @intentic/sandbox bench:harbor --report tb21-pilot-2026-12-15 --arms claude-code,intentic@tb21-pilot-2026-12-15-full,intentic@tb21-pilot-2026-12-15-lean   # two runs of one arm side by side
```

- `--suite` picks the benchmark, with its dataset, its pilot and its rules:
  - `tb21` (the default) is Terminal-Bench 2.1.
  - `lhtb` is Long-Horizon Terminal-Bench, pinned to the 46-task version its board ranks. Every task's agent gets 90 minutes (`override_timeout_sec` in a job config, which Harbor's command line has no flag for), and verifiers get no multiplier. Rewards are fractions, and a task counts as solved at 0.95 or more, as on its board.
- `--tasks pilot` (the default) runs the suite's fixed pilot:
  - TB 2.1: ten tasks, 3 easy, 4 medium and 3 hard, drawn by a seeded hash from those whose agent limit is at most 60 minutes.
  - LHTB: six tasks that fit two arms side by side (at most 2 CPUs and 4 GB each), split by whether the task runs until its limit and whether it has internet, drawn by a seeded hash with at most one of a family. The list and the rule are in `harbor-bench.ts`.
- `--tasks all` runs the whole dataset, and `--dataset` picks another one. `--agent-timeout <sec>` replaces the suite's limit, e.g. to smoke-test what happens at it.
- `--dev <dir>` runs the Intentic arm on a dev snapshot (see ADEMark above) instead of the published image.
- `--settings key=value[,key=value]` pins sandbox settings in the Intentic arm's box before the turn, as ADEMark's does. The box holds every experiment at a holdout of 0, so an Intentic run measures the treatments, not the mix a holdout would give users. To measure the other side of an experiment, hold every conversation out of it: `--settings toolHotSetHoldout=1` runs without the hot set (on an image older than 2026-12-19, whose settings still carry the experiments, `--settings toolHotSet=false` did the same). Give each such run its own `--prefix`.
- `--capture` saves every model request the Intentic arm sends (`harbor/capture.py`), for finding where a conversation's prompt stopped matching the provider's cache.
  - mitmproxy on the egress network re-signs the TLS, with a certificate the box trusts, and sends everything on through the egress proxy. So a captured box reaches the model's API and nothing else, whatever the task's network.
  - Bodies go to `<prefix>-capture/requests/`. Each line of `index.jsonl` names one request's box (by address), model, status, message id and usage.
  - Run one trial at a time (`--concurrency 1`, the default), or tell the boxes apart by their address.
- **Grading's downloads.** Most TB 2.x verifiers install curl, uv and pytest from public mirrors at grading time. On 2026-12-01, Ubuntu's archive and security hosts refused connections from this network for long stretches, which failed about half of all gradings, for every agent.
  - So by default every arm's task commands, and every verifier, get `http_proxy` pointing at a local apt cache (`harbor/apt-cache.Dockerfile`, started by the bench as `harbor-apt-cache`). It serves Ubuntu from kernel.org's mirror, with Canonical's as the fallback.
  - Debian 11's security updates moved to archive.debian.org when its support ended, but deb.debian.org still serves their indexes. So a bullseye image's `apt-get install curl` got 404 for every security update. On 2026-12-15 that failed every arm's grading of `qemu-startup`, and Harbor's own Claude Code install there. The cache sends Debian's security suites through nginx (`harbor/apt-cache-nginx.conf`), which goes to archive.debian.org for any file deb.debian.org answers 404. apt-cacher-ng alone moves to its next backend only when one can't be reached.
  - The cache's container carries a hash of its files, and the bench replaces a running one whose files have changed.
  - Only plain-HTTP traffic (apt) goes through it. The bridge passes the variable on to the bridged arms' commands, as Harbor does for its own agents.
  - `--direct` leaves apt on the public mirrors.
  - A client that honours `http_proxy` sends every plain-HTTP request there, a task's own services included: on 2026-12-02 Long-Horizon TB's `chess-mate` could not reach its `game:8080` through the cache, in both arms. So `--suite lhtb` runs direct (its verifiers install over https alone, which the cache never sees).
- `--verifier-timeout-multiplier` defaults to 2, for slow mirrors. The agents' own limits stay as the tasks set them.

Receipts go to `/work/.intentic/records/artifacts/harbor/jobs/`:
- One Harbor job per arm (`<prefix>-<arm>/`). Each trial keeps its `result.json`, its agent logs and its verifier's output.
- `<prefix>-report.md` and `<prefix>-report.json`.
- `--report a,b` reads several prefixes as one run, for a long run split into batches that each fit a session.
- In a report, `--arms` names the columns. A column `arm@prefix` reads that arm from that run alone (`arm@a+b` from several), so two runs of one arm (each with its own `--settings` or `--dev`) stand side by side.

A submission to a leaderboard needs that board's own rules. Long-Horizon Terminal-Bench takes all 46 tasks run once (`--suite lhtb --tasks all --trials 1 --direct`, on a network that reaches the mirrors) with the job folders and a `metadata.yaml` in a pull request to its Hugging Face dataset. Its board also counts reading its site or repository as reward hacking, so the report counts, per arm, the trials whose logs name them (no task's instruction does).

Opus 5.5's cyber safeguard flags some security tasks: `crack-7z-hash` was flagged in every arm on 2026-12-01. Claude Code then goes on with Opus 4.8 by itself. An Intentic turn holds for a person to choose instead, unless the turn asks for the fallback (`safeguardFallback`, `src/agent/run/harness/pinned-env.ts`), which the bench does. The report's last row counts, per arm, the trials that fell back and those a flag held; a cell reads "on Claude Opus 4.8" when another model went on.

The bridge's tests run without Harbor: `python3 -m unittest discover -s bench/harbor -p 'test_*.py'`. The agents' tests need Harbor, and the freehand arm's also need FreeHand: `uvx --from harbor==0.27.0 --with "freehand-ai @ https://github.com/microsoft/FreeHand/archive/<FREEHAND_COMMIT>.tar.gz" python -m unittest discover -s bench/harbor`.
