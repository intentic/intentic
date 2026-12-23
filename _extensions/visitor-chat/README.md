# intentic-visitor-chat

A chat widget for your own website, where each visitor's message is answered by an agent.

It installs from the registry as `intentic.visitor-chat`. The daemon's public door checks the site, rate and size of each
call; the backend applies the chat's sign-in, bot check and limits; a gateway process keeps replies written later.

## Rules

- The id is in every snippet pasted on customers' sites (`/door/intentic.visitor-chat/widget.js`). Do not change it. Old
  `/webchat/` paths are still forwarded here.
- An install runs `dist/` as it is. Every bundle must carry what it imports, so the gateway cannot use
  `api.daemon.rpc`.
- A visitor's words are a stranger's. Every message goes through the daemon's stranger rules, and a typed name is only
  display.
- The widget runs on someone else's page: it lives in a shadow root and shows nothing if the sandbox is asleep or the site
  is not allowed.

## Key files

- [intentic-extension.json](intentic-extension.json): events, public routes, gateway and template.
- [src/server/door.ts](src/server/door.ts): the chat's gates.
- [src/server/threads.ts](src/server/threads.ts): a visitor's thread and when it starts over.
- [src/gateway/gateway.ts](src/gateway/gateway.ts): late replies.
- [src/widget/element.ts](src/widget/element.ts): the widget.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-visitor-chat
pnpm --filter @intentic/ext-visitor-chat test
```
