# whatsapp

Pairs the sandbox to a WhatsApp number as a linked device: a capability card, a gateway process that holds the session and wakes automations, and a `whatsapp` CLI for the agent.

Installs from the registry as `intentic.whatsapp`, and is baked into no sandbox ([how it is delivered](../README.md#delivery)).
An install runs no package install, so the gateway and the CLI are bundled self-contained (`vite`, `noExternal`:
baileys, its WASM bridge and the `@intentic/*` SDK all ride inside). The one thing left out is sharp, a native module
no bundle can carry, which baileys loads optionally to thumbnail a photo it sends: a sent photo goes without its inline
preview and dimensions (baileys logs "failed to obtain extra info" and sends it anyway).

```mermaid
flowchart LR
    wa["WhatsApp<br/>linked device"] -->|"messages · contacts · history"| gw(["whatsapp gateway<br/>sandbox process"])
    gw --> store[("session store<br/>SQLite")]
    gw -->|"dispatch · pairing status"| daemon["Daemon<br/>listener routes"]
    daemon -->|"state · reply"| gw
    daemon --> turn["Agent turn"]
    turn --> cli["whatsapp CLI"]
    cli -->|"loopback control"| gw
    gw -->|"send"| wa
```

- The connection is unofficial: the gateway links the way WhatsApp Web does (Baileys), against WhatsApp's terms,
  and numbers get banned. The card and the skill both ask for a dedicated number.
- (2026-12-08) WhatsApp's own Agents feature is the official way to talk to the agent on WhatsApp, and lives in
  whatsapp-agent. An agent there gets a chat of its own with its creator and cannot reach any
  other chat, so this extension stays for what only a linked device does: reading and answering a number's chats and
  groups, and messaging its contacts. The card is named **WhatsApp number** and its one-liner opens with
  "Unofficial:" (the agent's opens with "Official:"); its hint, its automation source and its skill each point at
  the WhatsApp Agent card for someone who only wants to chat with the agent. Its ids (`whatsapp` card, provider and
  CLI, `whatsapp.message.send`) are unchanged, so existing cards, automations and action rules carry on.
- WhatsApp has no API to call, so the gateway holds the only session. The agent's `whatsapp` CLI (`dist/bin/whatsapp`,
  put on the agent's PATH by `contributes.bin`) forwards to the gateway's loopback control surface, found through a
  `gateway.url` file under the workspace's runtime directory. A chat can be named by JID, phone number or contact
  name; an ambiguous name is refused with the candidates rather than guessed. Like every agent-facing CLI here it
  prints errors to stdout and exits 2 on any failure, since an agent drops stderr.
- The card declares which of the CLI's commands act outward (`commandActions`: `send`, `reply`, `send-file` and
  `send-voice` send a message, `react` adds a reaction), so the sandbox's command guard holds each to the owner's action
  rules (`whatsapp.message.send`, `whatsapp.reaction.add`) before it runs, and the turn records it in Activity with its
  chat and text.
- Unlike the other messaging gateways it connects as soon as the card exists, because pairing starts then. The card
  shows a pairing code the owner enters on the phone, refreshed while unpaired. Its status is the gateway's report, as
  the card declares (`status: { from: "listener", pairingSteps }`): pending until a phone links and the connection
  reads ready, with the code and the phone's menu path while it pairs (2026-11-26: until then a WhatsApp branch in the
  daemon's cli handler said this).
- The card states the one-message limit a linked device sends at (`channel.messageLimit`, 65,536, which the gateway
  and the approvals inbox both read) and where people's data goes (`processors`: WhatsApp Ireland (Meta), EU/US).
- The device presents itself as Chrome on Ubuntu, using the current WhatsApp Web version. WhatsApp refuses a link-code
  request that names a made-up OS, and will not finish linking a client that reports a stale version. Baileys returns
  the code before WhatsApp has answered, so the client waits for that answer before the card shows the code, and shows
  WhatsApp's refusal in its place when the request is refused.
- WhatsApp hands a linked device the address book, chat list and recent messages once, right after pairing, then only
  changes. The gateway keeps all of it in a SQLite store inside the session directory, so it survives restarts and
  goes when the device is unlinked. A session that synced before the store existed gets its address book back from a
  one-time snapshot of the contacts collection. Older messages are asked of the phone on demand, counting back from
  the oldest one stored, so the phone must be online for that.
- People have two addresses: a phone JID and a privacy id (`@lid`), and WhatsApp increasingly delivers the second.
  The store maps one to the other, so an event's `author.id` is the phone number automations' sender rules are
  written in, and a send to a bare number goes to the chat WhatsApp actually keeps for that person.
- Sends go out one at a time with a timeout, because concurrent sends on one socket have misrouted messages between
  chats elsewhere. Markdown is rewritten into WhatsApp's own marks on the way out. A reply to a mention is sent whole
  when the turn ends.
- Removing the card or changing its number unlinks the device and wipes the session, store included.

## Key files

- [intentic-extension.json](intentic-extension.json) — the card, pairing guide, listener event, gateway process and `bin`.
- [src/client.ts](src/client.ts) — the only file that loads Baileys: pairing, reconnects, sending.
- [src/contact-book.ts](src/contact-book.ts) — the one-time recovery of the address book.
- [src/phone-history.ts](src/phone-history.ts) — asking the phone for a chat's older messages, and waiting for them.
- [src/store.ts](src/store.ts) — the session store, over one SQLite file ([store-db.ts](src/store-db.ts)): contacts, the
  `@lid` map and chats ([store-people.ts](src/store-people.ts)), the bounded message log
  ([store-messages.ts](src/store-messages.ts)), and people and chats read back as one list
  ([store-directory.ts](src/store-directory.ts)).
- [src/name-search.ts](src/name-search.ts) — the person or group a typed name or number means.
- [src/sync.ts](src/sync.ts) — Baileys' account events, written into the store.
- [src/listener.ts](src/listener.ts) — incoming messages to dispatched events, sender identity, typing indicator.
- [src/routes.ts](src/routes.ts) — the CLI's control routes and the text each one answers with.
- [src/cli.ts](src/cli.ts) — the agent's `whatsapp` CLI, a forwarder to the gateway's control surface.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-whatsapp   # dist/gateway.js and dist/bin/whatsapp, both self-contained
pnpm --filter @intentic/ext-whatsapp test
pnpm extension:standalone whatsapp                      # the folder its own repository holds
```
