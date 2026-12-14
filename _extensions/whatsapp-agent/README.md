# whatsapp-agent

Connects the sandbox to a WhatsApp agent, WhatsApp's official Agents feature: a capability card for its API key, a long-polling gateway that turns what the owner writes in the agent's chat into automation events and sends the answer back, and a `whatsapp-agent` CLI for the agent.

```mermaid
flowchart LR
    owner["Owner's WhatsApp<br/>the agent's chat"] <--> wa["WhatsApp Agent Platform<br/>api.whatsapp.com/agent/v1"]
    wa -->|"GET /updates (long poll)"| gw(["whatsapp-agent gateway<br/>sandbox process"])
    gw -->|"offset · owner id"| rec[("agents.json<br/>state directory")]
    gw -->|"dispatch"| daemon["Daemon<br/>listener routes"]
    daemon -->|"turn stream · deliver"| gw
    daemon --> turn["Agent turn"]
    turn --> cli["whatsapp-agent CLI"]
    cli -->|"loopback control"| gw
    gw -->|"POST /messages · /statuses · /media"| wa
```

- It is not the whatsapp extension (the workspace's `extensions/whatsapp`, installed on purpose since 2026-12-14), and does not replace it. An agent (WhatsApp → `Settings` →
  `Agents` → `Add agent`) is official, lives on the owner's own number and cannot be banned, but WhatsApp lets it do
  one thing: talk with the account that created it, in a chat of its own. It cannot read other chats, see contacts,
  join groups or write to anyone else (a send to anyone but the creator is refused 403, #131005). The linked device
  does all of that, unofficially and with a ban risk. The two cards are named so the catalog tells them apart:
  **WhatsApp Agent** here and **WhatsApp number** there, their one-liners opening with "Official:" and "Unofficial:", and each card's hint points at the other.
- The card takes the agent's API key (the agent's chat → `Chat info` → `API key`), which its Test checks with a poll
  that returns at once. The key stays in the gateway process: the card's `env` is empty, and the agent reaches the
  API only through the CLI. Its status is the gateway's report (`status: { from: "listener" }`), so it reads active
  only while a poll with that key works.
- The API is HTTPS and JSON with a bearer key ([src/api.ts](src/api.ts), after WhatsApp's developer manual of
  2026-08-25), so there is no SDK. Refusals are told apart by `error.code`. A 401, or a 400 #100 on a poll, is a key
  that no longer works (regenerated, the agent removed, WhatsApp reinstalled): fatal, with the card saying where to
  get a fresh one. A 429, or a 503 #131016 on a send, waits and tries again. A 500 or a timeout on a send is not
  retried, since that message may already have gone out.
- The gateway connects as soon as a card exists, automations or not (`connectWithoutAutomations`), so the card says at
  once whether the key works, and the offset keeps up: an automation switched on later answers what comes next, not a
  backlog. WhatsApp lets one poll per agent stand and answers the older one 409. One such 409 is this sandbox testing
  the key it was just given; four in a row is another program polling with the same key, and fatal.
- WhatsApp keeps an agent's updates for 30 days and a poll does not consume them, so the gateway writes where it
  stands (`next_offset`) to `agents.json` in its state directory, keyed by a fingerprint of the key, never the key.
  A restart, or a hosted sandbox waking from sleep, resumes there and answers what arrived meanwhile. There is no
  webhook, so nothing wakes a sleeping sandbox: a message waits until something else does. What is older than a day
  when it arrives is kept as context and not answered. A key polled for the first time reads everything WhatsApp kept
  and answers only the last ten minutes of it, so a hello typed before the key was pasted gets its answer.
- An agent may write only to its creator, and learns the creator's id (`user:<id>`, opaque) from the first message
  they send; the record keeps it, with their profile name. Until then the CLI's `send` and a delivery between turns
  say that the owner has to write first.
- Every message is addressed to the agent (`mentioned: true`); only the creator can write there. The channel is the
  card's id, so a delivery between turns goes back through the agent the conversation lives in. The answer is sent
  whole when the turn ends ([connector-runtime](../../_shared/connector-runtime)'s `paintReply`), the way the linked
  device's is: the API has no edits for a status card, and reactions are the owner's alone. While the turn runs, the
  message is marked read with WhatsApp's typing indicator, renewed every 20 s (it lapses after 25). Markdown is
  rewritten into WhatsApp's own marks on the way out (`toWhatsAppText`, shared with the linked device), tables as code.
- Context is what this process has seen in the chat, its own replies included, since the API keeps no history to
  read; a restart empties it. A quote names the message it quotes, and the gateway adds its words when it still
  holds them.
- Sends go out one at a time per agent, since WhatsApp does not keep concurrent sends in order. A message holds 4,096
  characters (`channel.messageLimit`) and a caption 1,024. Files go up through `POST /media` first, typed by their
  extension ([src/media.ts](src/media.ts)): `.jpg`/`.png` as a photo (5 MB), `.webp` as a sticker (500 KB), video,
  audio and documents up to 16 MB. An agent cannot send a voice note: audio arrives as a file to play.
- The card declares the CLI's outward actions (`commandActions`: `send` and `send-file` send a message), so the command
  guard holds each to the owner's rule for `whatsapp-agent.message.send`, and the turn records it in Activity. It
  states where the owner's messages go for the Data protection page (`processors`: WhatsApp Ireland (Meta), EU/US):
  WhatsApp says agent chats are not end-to-end encrypted, since a Meta service carries them for the agent.
- The rate limits are per agent: 12 sends, 12 read receipts and 15 polls a minute. A long poll holds 25 s, so an idle
  agent spends about 2.4 polls a minute.
- Built on [connector-runtime](../../_shared/connector-runtime); the runnable gateway ships in the messaging image pack.

## Key files

- [intentic-extension.json](intentic-extension.json) — the card, its guide, the listener event, the automation template, the gateway process and `bin`.
- [src/api.ts](src/api.ts) — the Agent Platform's HTTP API: polls, sends, read receipts, media, and which refusals wait and retry.
- [src/client.ts](src/client.ts) — one agent as the gateway holds it: where its poll starts, the poll loop, the records it keeps.
- [src/listener.ts](src/listener.ts) — messages to dispatched events, the reply sent back whole, "typing…", deliveries between turns.
- [src/routes.ts](src/routes.ts) — the CLI's control routes: send, send a file, download, status.
- [src/cli.ts](src/cli.ts) — the agent's `whatsapp-agent` CLI, a forwarder to the gateway's control surface.
- [skills/whatsapp-agent/SKILL.md](skills/whatsapp-agent/SKILL.md) — what the agent learns, and when to use the other WhatsApp card instead.

## Commands

```sh
pnpm --filter @intentic/ext-whatsapp-agent build   # dist/gateway.js, dist/cli.js
pnpm --filter @intentic/ext-whatsapp-agent test
```
