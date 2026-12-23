# whatsapp-agent

Connects WhatsApp's official Agents feature, so you can talk to your sandbox's agent from your own WhatsApp.

The card takes the agent's API key. A gateway process polls for messages, and a `whatsapp-agent` command lets the agent
send. For a number's other chats and groups, see [whatsapp](../whatsapp).

## Rules

- WhatsApp lets such an agent talk only with the account that created it. That person has to write first.
- There is no webhook, so a message cannot wake a sleeping sandbox. It is answered at the next start; anything over a
  day old is only kept as context.
- The key stays in the gateway process. The agent reaches the API only through the command.
- A send that fails with a server error or timeout is not retried: it may already have gone out.
- Only one program may poll with a key.

## Key files

- [intentic-extension.json](intentic-extension.json): the card, events, template and process.
- [src/api.ts](src/api.ts): the Agent Platform's API and which errors to retry.
- [src/client.ts](src/client.ts): the poll loop and where it resumes.
- [src/listener.ts](src/listener.ts): messages into events, and replies.
- [src/cli.ts](src/cli.ts): the agent's command.

## Commands

```sh
pnpm --filter @intentic/ext-whatsapp-agent build
pnpm --filter @intentic/ext-whatsapp-agent test
```
