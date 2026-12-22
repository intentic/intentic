# intentic-visitor-chat

Installs as **`intentic.visitor-chat`** from the registry (Extensions → Browse), and is baked into no sandbox, so a sandbox has no Visitor chat until someone installs it ([how it is delivered](../README.md#delivery)).

Its id is in every embed snippet already pasted on customers' sites (`/door/intentic.visitor-chat/widget.js`), as well as in the widget's own calls, so it stays. The daemon's public door finds the extension by its manifest's id, whatever connection id the install got ([public-door.routes.ts](../../_sandbox/sandbox/src/extensions/backend/public-door.routes.ts)).

Visitor chat is the chat widget a customer embeds on their own site. A visitor's message wakes an agent, and the agent answers them.

```mermaid
flowchart LR
    page["Customer page<br/>one script tag"] -->|"widget.js · config · message"| door["/door/intentic.visitor-chat<br/>the daemon's protections"]
    door --> backend["visitor-chat backend"]
    backend -->|"POST /listeners/webchat/dispatch?stream=1"| daemon(["daemon<br/>floor · holds · turns"])
    daemon -->|"ndjson frames"| backend
    backend -->|"reply as SSE"| page
    daemon -->|"/deliver: a held wake's answer,<br/>a person writing as the agent"| gateway["gateway process"]
    gateway --> outbox[(".intentic/records/<br/>webchat-outbox.json")]
    outbox -->|"messages poll"| backend
```

- The widget is served at `/door/intentic.visitor-chat/widget.js`, one of the public routes the manifest declares (`contributes.publicRoutes`). A snippet pasted before 2026-11-26 names `/webchat/widget.js`. The daemon forwards that path here (its `moved-doors.routes.ts`), along with the old widget's other calls.
- The daemon's door checks what it can on its own before the backend hears of a call:
  - that the chat exists, listens on `webchat` and is on;
  - that a message's or a poll's browser Origin is on the chat's allowed sites;
  - the caller's rate per minute and the body's size;
  - on `*/proven`, a solved proof of work signed to the visitor's thread.

  The backend holds the chat's own policy (`src/server/door.ts`): its sign-in, its Turnstile check with the site's own secret, its per-thread and per-day limits, and the widget's settings with their defaults.
- A message wakes the chat's automation through this extension's own listener, which declares `strangers: "visitor"`. The daemon's listener door holds such a wake to the same rules as any chat extension's message (`src/server/wake.ts`): the owner's floor for a website visitor, the automation's own approval, the daily wake limit, held wakes and the fire journal. The message names its automation, so it wakes that chat alone. The answer streams back as ndjson frames, and the backend passes it on to the visitor as server-sent events.
- A visitor's thread is the widget's conversation id. The backend keeps a record per thread under its state directory (`src/server/threads.ts`): when it last spoke, how many messages it sent, and which generation it is on. A thread quiet for longer than the chat's `sessionTtlMinutes` starts a fresh conversation, with the widget's transcript as its `history`, and needs a new bot check. The default is 24 hours, and the listener caps it at seven days.
- Some replies reach a visitor after their stream has closed: a held wake's answer once a person lets it through, or a person writing as the agent. The daemon delivers these to the listener's gateway, as it does for any channel. The gateway (`src/gateway/gateway.ts`, the manifest's `gateway` process) writes them into the reply outbox, `.intentic/records/webchat-outbox.json`, in the same shape the daemon used until 2026-11-26, and the widget's poll (`*/messages`) reads it there. The install probes stay at `.intentic/records/webchat-installs.json`.
- Who a signed-in visitor is comes from the daemon's `POST /listeners/webchat/identity`. The daemon verifies a Google ID token against the site's own client id and says whether the address belongs to the owner or a member. The backend passes that to the agent as a claim, and the roster never reaches the extension.
- The install panel (a side view, `src/InstallPanel.vue`) shows a chat's embed snippet and which sites loaded it, with one click to allow a refused site. The Automations view opens it with the `visitor-chat.install` command.
- Switched off or not installed, it answers nothing and its gateway does not run. The daemon still forwards the old `/webchat/` paths, and then answers them itself: the widget's path with a console line in the site saying the chat is not on, the rest with a 404.
- A late reply may belong to a conversation the daemon opened before the move, and then it names no thread. The gateway finds its chat from the replies already waiting for that visitor, or else uses the sandbox's only Visitor chat. When neither tells it which chat, it refuses the reply with a sentence (`src/gateway/deliver.ts`).

## The widget

- `src/widget` builds to one classic script (an IIFE) that finds its own `<script data-automation>` tag, fetches the chat's config and mounts `<intentic-visitor-chat>`. A sleeping sandbox or a disallowed origin renders nothing.
- By default the panel shows a short AI disclosure in the visitor's browser language (English, Polish, German, French or Spanish, with English for any other). A chat can set its own line or switch it off with `aiDisclosure: false`. The line stays visible beside the conversation.
- The launcher and panel live in a shadow root, so the host's CSS and the widget's never mix. Google sign-in and Cloudflare Turnstile are the exception: third-party iframes need the light DOM, projected through a `<slot>`. A script of theirs that fails to load is fetched again the next time the panel opens.
- A visitor is a thread id kept in `localStorage` per automation, or a Google ID token the sandbox verifies. A typed name is display only. The first message of a thread spends a proof-of-work or Turnstile challenge, and the next goes without one until the sandbox refuses the thread as expired (a 403, which reopens the check).
- Answers written later arrive by polling, which backs off while the sandbox is unreachable, stops while the visitor's tab is hidden, and collects at once when it is seen again or the network comes back.
- What it shares with the bug reporter's embed ([issue-sdk](../../_sandbox/issue-sdk)) is the contract's `embed` and `sse` modules: the script tag, the refusals, the proof of work, the default orange and the accent's label colour, the event names and the stream parser.

## What the build writes

An install runs `dist/` as it stands: nothing is installed or built at install time, so every bundle in it carries what it imports.

| Bundle | Built by | Runs as |
| --- | --- | --- |
| `dist/extension.js` | `vite.config.ts` | the manifest's `entry`: the install panel and the command, loaded by the editor with `vue`, `@tanstack/vue-query`, `@intentic/extension-api` and `@intentic/extension-ui` from the host |
| `dist/server.js` | `vite.server.config.ts` | the manifest's `server`, in the daemon's backend host |
| `dist/gateway.js` | `vite.gateway.config.ts` | the `gateway` process, `node dist/gateway.js` from the clone |
| `dist/widget.js` | `vite.widget.config.ts` | a classic script on a customer's page, served by the backend |

The gateway reads the daemon's `GET /automations` with `api.daemon.json` and the contract's schema, not through `api.daemon.rpc`. The connector runtime builds that typed client by `require`-ing the whole contract and oRPC at run time, which a bundle cannot carry and a clone has no `node_modules` to resolve. The backend still uses `api.daemon.rpc`, because the daemon's backend host provides it.

## Key files

- [intentic-extension.json](intentic-extension.json): the listener, the public routes, the gateway and the template.
- [src/server/door.ts](src/server/door.ts): the public routes' handler, which applies the chat's own gates and the widget's settings.
- [src/server/wake.ts](src/server/wake.ts): dispatches a message on the listener and passes its frames on as the widget's server-sent events.
- [src/server/threads.ts](src/server/threads.ts): a visitor's thread, with its generations, its limit and its bot check.
- [src/gateway/gateway.ts](src/gateway/gateway.ts): the gateway that puts a late reply into the outbox.
- [src/widget/main.ts](src/widget/main.ts): the widget's entry, which finds its own script tag and mounts the chat.
- [src/widget/element.ts](src/widget/element.ts): `VisitorChatElement`, the launcher, the panel, sending and reply polling.
- [src/widget/transport.ts](src/widget/transport.ts): the widget's calls to the door and the reader of its streamed answers.
- [src/widget/identity.ts](src/widget/identity.ts) and [src/widget/challenge.ts](src/widget/challenge.ts): who the visitor is, and the bot check.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-visitor-chat   # the four bundles above
pnpm --filter @intentic/ext-visitor-chat test
pnpm extension:standalone visitor-chat                      # the folder its own repository holds
```
