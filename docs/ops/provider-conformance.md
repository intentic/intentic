# Provider conformance

A release-gating test tier that drives each agent provider's real CLI, at the version the sandbox image pins, through the daemon's real adapter against a scripted local model.

```mermaid
flowchart LR
    suite(["wire.e2e suites<br/>@intentic/sandbox"]) --> adapter["daemon adapter<br/>codex · opencode · pi · claude code"]
    adapter --> cli["real provider CLI<br/>pinned by image-packs"]
    cli --> fake["@intentic/fake-model<br/>scripted, on loopback"]
    suite -. "asserts events<br/>and requests" .-> fake
```

- The suites are [`codex-wire.e2e.test.ts`](../../_sandbox/sandbox/src/e2e/codex-wire.e2e.test.ts), run against two model families whose wire formats differ, [`opencode-wire.e2e.test.ts`](../../_sandbox/sandbox/src/e2e/opencode-wire.e2e.test.ts), and [`pi-endpoint-wire.e2e.test.ts`](../../_sandbox/sandbox/src/e2e/pi-endpoint-wire.e2e.test.ts). Each spawns the real binary the way a live turn does and checks both the events the daemon receives and the requests the CLI sends.
- The Pi suite drives Pi the way a lean endpoint turn runs it. Pi reads the config directory the daemon writes for the turn (`runtimes/pi/pi-endpoint.ts`) and talks to the scripted server itself, with no translator in between. The suite checks that the model id arrives exactly as the server lists it, that the tool list is Pi's four built-ins and the question, that the system prompt is the daemon's, and that the local-server flags hold (`max_tokens`, no `store`, no `reasoning_effort`).
- [`runtime-capabilities-wire.e2e.test.ts`](../../_sandbox/sandbox/src/e2e/runtime-capabilities-wire.e2e.test.ts) holds every runtime's `AgentCapabilities` record to what its CLI does. It runs one scenario per axis against each row of a runtime table: Claude Code (the Agent SDK's bundled CLI), Codex and OpenCode. Pi's row has no scenario driver yet; the Pi suite above covers its endpoint turns. A claim known to be broken runs as an expected failure, and a runtime it cannot drive is listed as skipped with the reason ([the sandbox README](../../_sandbox/sandbox/README.md#commands) has the rest).
- [`opening-request-wire.e2e.test.ts`](../../_sandbox/sandbox/src/e2e/opening-request-wire.e2e.test.ts) measures what each loop sends before a turn's first word, on every profile, and holds it to the budgets and floors below.
- Nothing leaves the machine: no credential, no vendor, no quota. A vendor outage cannot make it fail, which is why `verify-providers` in `ci.yml` is a required success for the release.
- It never skips quietly. With `INTENTIC_E2E_PROVIDERS=1` set and a CLI missing, the suite fails and names the pack to install.
- The versions come from the pack Dockerfiles in [`image-packs/`](../../_sandbox/sandbox/image-packs), which [`install-provider-clis.sh`](../../_tools/scripts/ci/install-provider-clis.sh) reads. `packs.integration.test.ts` keeps those pins in step with the daemon's own dependencies.
- The nightly `provider-canary` job runs the same suites against each CLI's newest release. A failure there means "do not bump yet"; it gates nothing.

## Running it

1. `bash _tools/scripts/ci/install-provider-clis.sh` installs `@openai/codex`, `@opencode/cli` (OpenCode 2) and `@earendil-works/pi-coding-agent` (the `pi` CLI) globally, and `@cursor/sdk` into `INTENTIC_CURSOR_SDK_DIR` (default `/opt/cursor-sdk`), all at the pack pins. `--latest` installs the newest instead.
2. `pnpm e2e:providers` from the repository root builds what the suites import and runs them. `pnpm --filter @intentic/sandbox e2e:providers` runs them alone.
3. The package script sets `INTENTIC_E2E_PROVIDERS=1`; without it the suites stand down.

## Adding a provider

1. Pin its CLI in a pack Dockerfile, add the pack to a profile in `image-packs/profiles.json`, and teach `install-provider-clis.sh` to read that pin. A capability card that installs the CLI names that pack (`pack` on an agent card, as the Pi card in `_extensions/acp-agents` does) rather than pinning it a second time.
2. Give its runtime a row in `src/e2e/runtime-conformance/runtimes.testing.ts` in `@intentic/sandbox`, with a driver in `drivers/` that runs one turn through the real adapter against `startFakeModel`. Every capability scenario then runs for it.
3. For what is its own and no capability names, add `src/e2e/<provider>-wire.e2e.test.ts`: gate it with `e2eTier("<provider> wire conformance", { enabledBy: "INTENTIC_E2E_PROVIDERS" })`, and fail when the binary is missing.

## Opening request sizes

A turn's first request carries the loop's own instructions, one definition for each tool it can call, and the sandbox's instructions and notes, all before the person's words. On a local model that cost decides whether the window can hold a turn at all. The profiles set a budget for it in `promptBudgetTokens` (contract `models/harness/harness-profile.ts`): 8,000 tokens for lean and 20,000 for standard. Strong has no budget.

Measured on 2026-12-05 with one endpoint turn per loop and profile. The Claude Code strong and standard rows were remeasured on 2026-12-15 with Claude Code 2.1.346 after the guidance cleanup. The daemon planned each turn on a fresh sandbox's mounts and ran it on the CLI at the image's pin. The model's declared window was large enough to hold the full turn. Token counts use the o200k estimate (`estimateTokens` in `@intentic/base`, within 4% of the tokenizer). A local model's tokenizer may count differently.

| Loop | Profile | System | Tools (count) | Messages | On the wire | Published image | Floor |
|---|---|---:|---:|---:|---:|---:|---:|
| Claude Code | strong | 3,355 | 9,503 (28) | 135 | 12,993 | 12,993 | 13,700 |
| Claude Code | standard | 2,495 | 17,920 (47) | 136 | 20,551 | 31,701 | 33,300 |
| Claude Code | lean | 688 | 4,152 (10) | 135 | 4,975 | 4,975 | 5,300 |
| OpenCode | strong | 3,236 | 16,867 (57) | 8 | 20,111 | 31,261 | 32,900 |
| OpenCode | standard | 3,257 | 16,222 (57) | 8 | 19,487 | 30,637 | 32,200 |
| OpenCode | lean | 1,412 | 2,977 (12) | 8 | 4,397 | 4,397 | 4,700 |
| Pi | strong | 2,390 | 11,088 (35) | 16 | 13,494 | 24,644 | 25,900 |
| Pi | standard | 2,390 | 10,380 (35) | 17 | 12,787 | 23,937 | 25,200 |
| Pi | lean | 398 | 1,748 (8) | 16 | 2,162 | 2,162 | 2,300 |
| Codex | strong | 6,034 | 12,184 (20) | 114 | 18,332 | 29,482 | 31,000 |
| Codex | standard | 6,034 | 12,409 (20) | 115 | 18,558 | 29,708 | 31,200 |
| Codex | lean | 945 | 4,217 (15) | 114 | 5,276 | 5,276 | 5,600 |

- **On the wire** is what the suite's request held. **Published image** adds the servers that come from outside programs, which the suite cannot run: the credential-free browser (34 tools, 7,381 tokens), the desktop (1,607), and the network (2,043) and pipelines (118) extensions. That is 11,150 tokens in all, taken from the daemon's tool-schema ledger. Lean's role leaves those servers out, and Claude Code's tool search defers them on strong.
- **Floor** is the published figure plus 5%, rounded up to the hundred. It lives in [`harness-floors.ts`](../../_sandbox/sandbox/src/agent/prompt/window/harness-floors.ts). The window gate refuses a turn whose window cannot hold the floor, a reply and the composed prompt (`context-budget.ts`). The trim sheds guidance and optional notes when the window is short of the floor, a reply and 32k of working room (`context-trim.ts`). Muse has no driver yet, so it has no floor and nothing gates it.
- Lean fits 8k on every loop. OpenCode's lean turn used to send 27 tools and 7,790 tokens. Its session now allows only the core tools and the turn's own servers (`opencode-session-rules.ts`).
- Standard is over 20k on every loop. The suites list those loops in `STANDARD_OVER` and hold each one at its floor until the profile carries less. What fills a standard turn:
  - Every loop: the credential-free browser (7,381), subagents and workflows (about 3,500, `spawn` alone 1,139), diagnostics (about 2,500), the network extension (2,043) and the desktop (1,607).
  - Claude Code: its own built-in tools, with tool search off. `SendMessage` is 1,471, `Agent` 1,171, `EnterPlanMode` 1,024, the `Task*` tools about 2,300, `NotebookEdit` 407 and `WebSearch` 205.
  - OpenCode: its own extra tools. `automation_*` is about 1,400, `generate_image` and `generate_video` about 1,000, and the `opencode_*`, session and worktree tools about 1,200.

Two suites hold these numbers. [`opening-request-budget.test.ts`](../../_sandbox/sandbox/src/agent/prompt/window/opening-request-budget.test.ts) runs in the normal suite with no CLI. It plans every turn, measures the sandbox's share (composed text plus the daemon's mounted tool definitions), and adds back each loop's own share (`LOOP_OWN` in `opening-request.testing.ts`). A mount, tool description or note that grows a turn past its budget or floor fails there. The wire suite checks every figure above against the real CLIs. It also fails when a loop's own share moves by more than 5% (at least 300 tokens), as a pin bump can do. When either suite fails, measure again on the wire and update the floor and `LOOP_OWN` together.

## The opening request and the prompt cache

Anthropic caches a request's prefix, in the order tools, system, messages, and a later request reads from the cache only up to the first byte where it differs. Claude Code marks cache breakpoints at the end of its system blocks and of its messages. So a new conversation or subagent reads what an earlier one wrote only as far as both requests are identical.

On the Claude Code loop the Intentic prompt goes out in two blocks (`sdkSystemPrompt` in [`system-prompt.ts`](../../_sandbox/sandbox/src/agent/prompt/system-prompt.ts)), split at the Agent SDK's `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`:

- First the base, then the guidance paragraphs marked `shared` in [`guidance.ts`](../../_sandbox/sandbox/src/agent/prompt/guidance.ts). These read the same in every conversation of one sandbox, since they depend only on the runtime, the machine and the sandbox's settings.
- Then the paragraphs that can differ between two conversations (who is watching, lead or child, an experiment arm, what the turn mounted), and the turn's own additions (the role note and `AGENTS.md`).

The CLI sends each part as its own system block with its own breakpoint. Talking to Anthropic as first party, it also marks the first block's scope as global. The text is the same as one string would carry, in the same order: the shared paragraphs come first in `ENTRIES`. The Claude mode leaves the split to the CLI, with the preset first and Intentic's text appended after it. A custom prompt goes as one string. `system-prompt.test.ts` and `guidance.test.ts` check that what differs between conversations stays after the shared part.

Measured on 2026-12-15 by replaying opening requests the CLI 2.1.347 composed in a bench box, sent to Anthropic in writer and reader pairs (`claude-opus-5-5`):

| Reader | Before the split: read / written | After: read / written |
|---|---:|---:|
| A lead with the writer's tools whose guidance differs in one arm's paragraphs | 10,411 / 8,426 | 12,476 / 6,361 |
| The child the writer spawned | 0 / 18,869 | 0 / 18,871 |

The global scope made no difference in either case. Over 1 to 15 December this sandbox's ledger has 517 Claude Code openings. About 60 of them had an earlier opening still in the cache with the same tools but other guidance, which is where the split helps: about 220,000 input-token equivalents in two weeks.

The rest of the opening is still written again for each conversation:

- **The tools differ between a lead and its child.** `Bash`'s description carries the turn's timeout ceiling (`BASH_MAX_TIMEOUT_MS`, `pinned-env.ts`): 10 minutes for an attended lead, 60 for a child or an unattended turn. It is the second tool, so nothing after `Agent` is shared. The spawn tool's description also names the conversation's own provider, model and effort (`subagent-wait.ts`).
- **The experiment arms that change the tool list** (the hot set, `contextPrune`; `agent/run/decide/experiments.ts`) split conversations into separate caches.
- **Claude Code's own system message** follows the first user message, which is the conversation's own. That message holds the environment, the deferred tool list, the agent types and the skills, about 6,000 tokens here. The CLI decides its place.
- **The account, the model, the CLI version and the cache's lifetime.** The cache is per organization. Children write entries that last five minutes, leads one hour.
- **A checkout outside `/work`.** The code tool's description names the turn's own folder, so no two conversations share their tools. A bench box on 2026-12-15 ran this way even with its volumes.
