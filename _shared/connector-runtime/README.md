# connector-runtime

The shared engine of the chat connector gateways: connecting, passing messages to the daemon, and posting answers.

Each connector extension runs its own gateway, which holds the connections to the chat service. The daemon holds none. A
gateway is a process of its own, or a module the extension host runs on a thread beside others. A connector supplies its hooks and a `ChatSurface` (how to post, edit and react), and gets the rest here.

## Rules

- A heard message is written to disk before the daemon is asked, and retried until the daemon takes it. Do not
  acknowledge a platform's message before `onKept` says it is safe.
- Gateways reach the daemon only through the listener routes of their own provider.
- Text of an answer the chat cannot take for now goes to the daemon's outbox, which delivers it later. A post that may have
  arrived is never sent again.
- A held connection that does not hear its service now says so (`hearing`), or its card goes on showing connected.
- Duplicate keys, chat history and typing state live in memory and are lost on restart.
- A hosted sandbox sleeps and its connections with it. A connector that should hear messages then must point the service
  at a wake URL (`ctx.api.sleep`).
- One gateway holds every connection of its provider, so a stray error in one is logged instead of ending it.
- A gateway reads its environment from what it is handed and ends itself only through `stop`: on a thread it has neighbours.
- A connector whose library loads native code (Discord's voice) names no `module` in its manifest and stays a process.

## Key files

- [src/gateway.ts](src/gateway.ts): `connectorGateway` (both forms), `runConnectorGateway` (a process alone) and the hooks.
- [src/daemon.ts](src/daemon.ts): the client for the daemon's listener routes.
- [src/chat-reply.ts](src/chat-reply.ts): the reply in Slack, Discord and Telegram.
- [src/reply.ts](src/reply.ts): the answer sent once at the end, as WhatsApp does.
- [src/post-or-keep.ts](src/post-or-keep.ts): posting an answer, or handing what is unsent to the daemon.
- [src/post-failure.ts](src/post-failure.ts): what a failed post says about its message.
- [src/durable/dispatch-spool.ts](src/durable/dispatch-spool.ts): keeping messages while the daemon is away.
- [src/cards/](src/cards): a card's tools from its command line, its sign-in, and actions the owner approves.
- [src/testing.ts](src/testing.ts): a gateway's own process under test, with its chat service served locally.
- [src/chunks.ts](src/chunks.ts): cutting long answers without breaking code blocks.
