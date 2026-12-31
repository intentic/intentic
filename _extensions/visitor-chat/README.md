# intentic-visitor-chat

A chat widget for your own website, where an agent or a person answers each visitor.

It installs from the registry as `intentic.visitor-chat`. The daemon's public door checks the site, rate and size of each
call; the backend applies the chat's sign-in, bot check and limits, keeps every conversation and decides who answers; a
gateway process takes replies the agent writes later. People answer on the Contacts page.

## Rules

- The id is in every snippet pasted on customers' sites (`/door/intentic.visitor-chat/widget.js`). Do not change it. Old
  `/webchat/` paths are still forwarded here.
- An install runs `dist/` as it is. Every bundle must carry what it imports, so the gateway cannot use
  `api.daemon.rpc`.
- The backend is the only writer of the conversations, one file each in `.intentic/records/visitor-chats/`. The gateway hands
  its replies over to it.
- A person who writes in a chat has it until they hand it back, so a visitor never gets two answers to one message.
- A browser reads a conversation only with the secret it started it with. The conversation id also stands in logs.
- A visitor's words are a stranger's. Every message goes through the daemon's stranger rules, and a typed name is only
  display.
- The widget runs on someone else's page: it lives in a shadow root and shows nothing if the site is not allowed.
- A sandbox that is off is ordinary. The bubble hides until it answers again, and an open panel says it is offline and
  loses nothing. Only a chat with something to collect asks on a timer.

## Key files

- [intentic-extension.json](intentic-extension.json): events, public routes, gateway and template.
- [src/server/door.ts](src/server/door.ts): the chat's gates.
- [src/server/visitors/answering.ts](src/server/visitors/answering.ts): who answers, and when the agent steps in.
- [src/server/visitors/thread.ts](src/server/visitors/thread.ts): one conversation, as it is kept.
- [src/visitors/VisitorConversation.vue](src/visitors/VisitorConversation.vue): a visitor on the Contacts page.
- [src/widget/element.ts](src/widget/element.ts): the widget.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-visitor-chat
pnpm --filter @intentic/ext-visitor-chat test
```
