# connector-runtime

The shared engine of the chat connector gateways: connecting, passing messages to the daemon, and posting answers.

Each connector extension runs its own gateway process. The gateway holds the connections to the chat service. The daemon
holds none. A connector supplies its hooks and a `ChatSurface` (how to post, edit and react), and gets the rest here.

## Rules

- A heard message is written to disk before the daemon is asked, and retried until the daemon takes it. Do not
  acknowledge a platform's message before `onKept` says it is safe.
- Gateways reach the daemon only through the listener routes of their own provider.
- Duplicate keys, chat history and typing state live in memory and are lost on restart.
- A hosted sandbox sleeps and its connections with it. A connector that should hear messages then must point the service
  at a wake URL (`ctx.api.sleep`).
- One process holds every connection, so a stray error in one is logged instead of ending the process.

## Key files

- [src/gateway.ts](src/gateway.ts): `runConnectorGateway` and the hooks.
- [src/daemon.ts](src/daemon.ts): the client for the daemon's listener routes.
- [src/chat-reply.ts](src/chat-reply.ts): the reply in Slack, Discord and Telegram.
- [src/painter.ts](src/painter.ts): the answer sent once at the end, as WhatsApp does.
- [src/durable/dispatch-spool.ts](src/durable/dispatch-spool.ts): keeping messages while the daemon is away.
- [src/cards/](src/cards): a card's tools from its command line, its sign-in, and actions the owner approves.
- [src/chunks.ts](src/chunks.ts): cutting long answers without breaking code blocks.
