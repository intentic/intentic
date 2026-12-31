# fake-model

A local model endpoint that answers from a test's script, so a provider's real CLI runs end to end with no token, network or vendor.

```mermaid
flowchart LR
    test["wire e2e test<br/>_sandbox/sandbox"] -->|"script"| fake(["fake-model"])
    test --> cli["real provider CLI<br/>codex · opencode · claude code"]
    cli -->|"HTTP + SSE"| fake
    fake -->|"requests · bearers"| test
```

- The CLI reads its real config and builds its real prompt, then posts here. `requests` keeps every body that reached the wire, so a test asserts on what the CLI actually sent instead of trusting a canned event list.
- Serves the OpenAI Responses (`/v1/responses`), Chat Completions (`/v1/chat/completions`) and Anthropic Messages (`/v1/messages`) surfaces plus a `/models` listing. Any other path gets a 404 that names the served surfaces. Chat and Anthropic bodies are recorded in Responses shape (`system` as `instructions`, `messages` as `input`, every other field as sent), so one set of readers works for all three. The Anthropic surface takes its key as `x-api-key` or a bearer and answers `count_tokens` without spending a step.
- A `ScriptedStep` answers with text, a shell call, a function call (under a `namespace` where the request offered the tool in one, as Codex offers an MCP server's), a freeform `custom` call (Codex's `apply_patch`), an HTTP failure, or a `hang` that takes the request and never answers. `overMs` says a Messages answer over that long, a word at a time. Steps are consumed in order and the last one repeats. `respond` picks a step by request content instead, which survives retries.
- On the Anthropic surface a shell step is the Claude Code CLI's `Bash` tool_use and a call step names its tool.
- Codex has two tool shapes: `shell` is the `exec_command` tool of `codex app-server`, `execScript` the JS `exec` tool of `codex exec`.
- The instruction reader follows base-prompt replacements on resumed threads, including the later
  `<model_instructions>` developer messages Codex 0.164 sends while keeping the original prompt in history.
- Its consumer is the provider conformance tier (`e2e:providers`), which gates releases because it spends nothing and no vendor outage can fail it.

## Key files

- [src/server.ts](src/server.ts) — `startFakeModel`, `ScriptedStep`, and the per-surface routing.
- [src/responses.ts](src/responses.ts) — Responses wire frames and readers such as `userMessages` and `toolNames`.
- [src/server.test.ts](src/server.test.ts) — the script machine and readers, by example.

## Commands

```sh
pnpm --filter @intentic/fake-model test
pnpm --filter @intentic/sandbox e2e:providers   # needs the pinned provider CLIs on PATH
```
