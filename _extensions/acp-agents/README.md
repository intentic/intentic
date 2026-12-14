# acp-agents

A data-only extension that adds connection cards for running OpenCode, Gemini CLI, Pi or any Agent Client Protocol agent as a chat provider.

```mermaid
flowchart LR
    manifest(["acp-agents<br/>agent cards"]) --> card["Capabilities grid<br/>command · env · login"]
    card --> daemon["Daemon agent handler<br/>spawn + probe"]
    daemon -->|"ACP over stdio"| agent["ACP agent process"]
    daemon -->|"pi --mode rpc"| pi["Pi CLI"]
    picker["Chat model picker"] --> daemon
```

- Holds no code: the manifest declares four `agent`-kind cards (`opencode`, `gemini`, `pi`, `acp-agent`) and their form fields, and the daemon's generic agent handler does the rest.
- Adding an ACP card spawns the command and runs an ACP `initialize` probe, so a command that does not speak ACP fails at the card with its stderr, before any chat depends on it. The agent then appears as a provider in the chat's model picker.
- The agent runs inside the sandbox over stdio and keeps its own credentials: API keys in `env`, which the form draws as rows of a name and a masked value (`keyValue`) and stores as the `KEY=VALUE` lines the daemon reads, or a `loginCommand` the card's Sign in runs in a terminal. Gemini's is `NO_BROWSER=true gemini`, its interactive sign-in told to print a link and take the code back, since the sandbox's browser is not the owner's.
- Pi is the one card here that does not speak ACP. The reserved `pi` id runs Pi over its own RPC protocol (`pi --mode rpc`, one process per turn), which carries what ACP does not: mid-turn steering, an effort level, slash commands, and the sandbox's MCP tools, instructions, skills and hooks inside the turn. Its probe asks Pi itself whether it has configured models, so the card tells a missing CLI from a missing sign-in. Use **Sign in** on the card to open Pi, then `/login` and `/model`. Pi keeps its credentials in `~/.pi/agent` (or `PI_CODING_AGENT_DIR`), and does not import the sandbox's Claude Code or Codex sign-ins. Claude subscription sign-in in third-party harnesses uses paid extra usage, billed per token.
- Pi's card names the `pi` feature pack (`pack`, extension API 2.68.0): the standard image already bakes it, so adding the card needs no rebuild there, and an image without it gets the pack in the rebuild the card starts, with the card pending until then. The other cards install nothing: their command must already be on the sandbox PATH. Model endpoint turns run on the image's `pi` with a config directory of their own; where the Pi card is added, they use its `command`.
- Baked into every sandbox image; switching it off on the Extensions tab removes exactly these cards. Pi had an extension of its own, `pi-agent`, until 2026-12-14; its card keeps the id `pi`, so a sandbox that added it keeps it.

## Key files

- [intentic-extension.json](intentic-extension.json) — the four cards, their defaults and setup hints.
- [../../_sandbox/sandbox/src/capabilities/handlers/agent.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/agent.handler.ts) — what adding a card does: spawn and probe, ACP or Pi RPC.
- [../../_sandbox/sandbox/src/runtimes/acp/acp-adapter.ts](../../_sandbox/sandbox/src/runtimes/acp/acp-adapter.ts) — serves chat turns for any ACP `agent` card.
- [../../_sandbox/sandbox/src/runtimes/pi/pi-agent.ts](../../_sandbox/sandbox/src/runtimes/pi/pi-agent.ts) — the daemon side that runs a turn over Pi's RPC.
- [../../_sandbox/sandbox/image-packs/pi.Dockerfile](../../_sandbox/sandbox/image-packs/pi.Dockerfile) — the pack the Pi card installs.
