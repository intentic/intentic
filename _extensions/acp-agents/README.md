# acp-agents

A data-only extension that adds connection cards for running OpenCode, Gemini CLI, Pi or any Agent Client Protocol agent as a chat provider.

It holds no code: the manifest declares the cards, and the sandbox's agent handler runs them.

## Rules

- Adding an ACP card starts the command and checks that it speaks ACP, so a wrong command fails on the card.
- The agent keeps its own credentials, as environment values on the card or through its Sign in button.
- Pi does not speak ACP. The id `pi` is reserved and runs over Pi's own RPC protocol. It does not reuse the sandbox's Claude or Codex sign-ins.
- Only Pi installs anything (the `pi` image pack). Other commands must already be on the sandbox's PATH.

## Key files

- [intentic-extension.json](intentic-extension.json): the four cards.
- [../../_sandbox/sandbox/src/capabilities/handlers/agent.handler.ts](../../_sandbox/sandbox/src/capabilities/handlers/agent.handler.ts): what adding a card does.
- [../../_sandbox/sandbox/src/runtimes/acp/acp-adapter.ts](../../_sandbox/sandbox/src/runtimes/acp/acp-adapter.ts): chat turns for an ACP agent.
- [../../_sandbox/sandbox/src/runtimes/pi/pi-agent.ts](../../_sandbox/sandbox/src/runtimes/pi/pi-agent.ts): turns over Pi's RPC.
