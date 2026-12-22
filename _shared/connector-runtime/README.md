# connector-runtime

The gateway runtime every chat connector extension runs on: the reconcile loop, the daemon client, the team-chat reply, reply painters and listener memory, written once for all providers.

```mermaid
flowchart LR
    provider["Slack · Discord · Telegram<br/>WhatsApp · IMAP · Google"] <--> gateway(["runConnectorGateway"])
    gateway -- "/listeners routes<br/>state · dispatch · status · stop" --> daemon["Sandbox daemon"]
    daemon -- "ndjson turn stream" --> reply["Chat reply<br/>(Discord, Slack, Telegram)"]
    daemon -- "ndjson turn stream" --> painter["Buffered painter<br/>(WhatsApp, WhatsApp Agent)"]
    reply -- "ChatSurface" --> provider
    painter --> provider
```

- Runs in the sandbox as each connector extension's auto-started process, not inside the daemon. The daemon holds no
  provider connection; the gateway opens them and talks to the daemon only through the provider-scoped listener
  routes, over the process's own extension api (`connectExtensionProcess` from `@intentic/extension-api/runtime`, the
  api a `server` bundle is handed), which presents the extension's own token. A connector gets that api as `ctx.api`:
  its state directory (`ctx.api.stateDir`, where WhatsApp keeps its sessions and IMAP its watermarks), its settings and
  the workspace's events. The daemon answers those routes only for the extension whose manifest names that provider as
  its listener, and `/state` hands it only the connectors whose card that extension contributes. Their paths and the
  `/state` feed's schema come from the contract's `./protocol/doors/listener-protocol` subpath, the declaration the daemon serves
  from, so a gateway loads no more of the contract.
- A gateway's connection sleeps with a hosted machine. `ctx.api.sleep` (2026-11-27) is how a connector hears what arrives
  meanwhile: point the provider at `ctx.api.sleep.wakeUrl(...)` from a `beforeSleep` handler, and undo it when
  `ctx.api.sleep.boot()` says the last stop was a sleep ([extension-api](../extension-api#hosted-sleep)).
- `runConnectorGateway` reconciles the connections a connector wants against the daemon's state when something moves:
  the daemon's poke when an automation or capability changes, a connector's `control.changed()` when a connection it
  holds ends or its status moves, and the end of a fatal connect's backoff. Each posts status at once. The status post
  is also the gateway's lease, repeated every 30 s, and a lease tick that finds a connection dead or not yet open
  reconciles first (`gatewayCadence` in `gateway.ts`). It serves `/health` and shuts down on SIGTERM. A connector
  supplies only its `GatewayHooks`.
- `createBufferedPainter` is the simpler path both WhatsApp gateways take: it sends the answer once at the end. A
  linked device would be flagged for rapid edits as automation, and the official Agent Platform has no edits at all;
  neither has threads to keep a card in. `toWhatsAppText` rewrites the Markdown a model writes into WhatsApp's own
  marks for both, so the two cannot drift apart.
- Long text is cut by `chunkMessage`: at a paragraph, line or space when one is near, and a code block cut in two is
  closed in one message and reopened, language included, in the next. `tablesToCode` redraws Markdown tables as
  aligned code, since chat clients show them as raw pipes. Every delivery and the buffered painter cut this way.
- `trackTurnProgress` folds the dispatch stream's progress frames (the turn it opened, each step of its work, its
  checklist, a hold or a queue) into what a status shows, and `stepPhrase` words a step ("Ran `pnpm test`").
  `statusCardOf` turns that into what a status card says (where the work stands, the steps it lists, the checklist,
  whether it offers Stop); each gateway only draws it, as an embed or as Block Kit.
- `createChatReply` is a team chat's answer to one addressed message, the same on every platform that has threads
  and edits: a mark the moment the message is heard, a status card once the work outlasts a quick answer, a short line
  of narration on the card and the answer posted below as ordinary messages, a mark for how it ended, a message
  steered into the running turn taking that turn's marks, and a notice instead of a card working forever when the
  stream breaks. A platform supplies a `ChatSurface`: how to post, draw and edit a card, put a mark on a message,
  open a thread and say "typing…". Discord, Slack and Telegram run on it; what is addressed to the bot, and which thread a
  message belongs to, stays in each gateway, because each platform decides that differently. `runRegistry`,
  `joinedThreads` and `stopFromChat` are the memory and the Stop button every such gateway needs around it.
- `paintReply` dispatches a message that addressed us and sends each automation's answer back through that painter,
  posting a failed turn's notice and retiring the typing indicator; `deliverChunked` is the `/deliver` door's
  chunk loop, trying the next bot only while nothing has posted. Each platform's one-message ceiling is what the
  gateway's own card declares (`channel.messageLimit`), read from its manifest with `declaredMessageLimit`; how a
  platform decides a message is addressed to us stays in its gateway.
- Nothing heard is lost to a daemon that is down. Every dispatch goes through the spool ([src/durable/dispatch-spool.ts](src/durable/dispatch-spool.ts)):
  the message is written under the extension's state directory before the daemon is asked, and stays there, retried
  with backoff and across a gateway restart, until the daemon admits it, which today's daemon says only once the
  message is in its durable inbox. Every try names the message by one key (the contract's `idempotency-key`), so the
  daemon admits a retry it already took once, and a platform's redelivery of a message already kept is not sent twice.
  A message answered live is retried in place while its reply waits; past two minutes it is replayed plain with
  `answer=channel`, and the daemon answers it in its thread. `onKept` says when a message is safe, which is when Slack's
  envelope is acked. A spool that cannot write tries the message once, as before it existed; a message kept a day is
  given up and logged.
- `/deliver` posts a reply id once ([src/durable/delivery-receipts.ts](src/durable/delivery-receipts.ts)): the daemon's reply outbox
  retries a reply whose answer never came back, and a repeat of an id posted in the last two days answers the first
  post's result. The gateway's status declares it (`features: ["deliver-id"]`), and a daemon retries such an
  ambiguous failure only through a gateway that does.
- Listener memory (duplicate delivery keys, chat rings, typing heartbeats) is bounded and forgotten on restart, with the
  defaults every gateway shares (`RECENT_KEYS_MAX`, `HISTORY_LIMIT`, `TYPING_MAX_MS`).
- A gateway with a CLI publishes its loopback address at the contract's `extensionGatewayUrlFile`, keyed by provider
  beside the extensions' own directories; the CLI finds it with `readGatewayUrl`, which walks up from wherever the agent
  stands.
- One process holds every connection, so once it is serving, a stray rejection in one connector is logged instead of
  taking the rest down. A gateway that cannot start still exits non-zero, and its reports to the daemon never reject.

- The daemon client also carries a person's Stop (`stop`), which the daemon answers by the automation's own sender
  rules, and `/deliver` takes the conversation's thread beside its channel, so what is said between turns lands in it.

## Key files

- [src/gateway.ts](src/gateway.ts) — `runConnectorGateway`, `GatewaySpec` and the hooks a connector implements.
- [src/daemon.ts](src/daemon.ts) — the client for the daemon's listener routes.
- [src/chat-reply.ts](src/chat-reply.ts) — `createChatReply` and the `ChatSurface` a team-chat platform implements.
- [src/status-card.ts](src/status-card.ts) — what a status card says, before any platform draws it.
- [src/painter.ts](src/painter.ts) — the buffered and per-automation painters.
- [src/progress.ts](src/progress.ts) — a turn's progress as a status shows it, and how a step is worded.
- [src/chunks.ts](src/chunks.ts) — code-aware message cuts, tables redrawn as code, and Markdown into WhatsApp's own marks.
- [src/reply.ts](src/reply.ts) — `paintReply`, `deliverChunked` and the shared listener constants.
- [src/listener-memory.ts](src/listener-memory.ts) — dedupe keys, chat rings and typing heartbeats.

## Commands

```sh
pnpm --filter @intentic/connector-runtime test
```
