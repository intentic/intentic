---
name: whatsapp-agent
description: Message the owner in this sandbox's own WhatsApp agent chat (WhatsApp's official Agents feature) via the whatsapp-agent CLI, send them files, fetch files they sent, or set the agent up. Use when asked to message or notify the owner on WhatsApp. Not for other people's chats or groups.
---

# WhatsApp Agent (connected)

This sandbox is connected to a **WhatsApp agent**: WhatsApp's official Agents feature (`Settings` → `Agents`). The
agent has one chat of its own with the person who created it, the owner, and nothing else:

- It can write **only to the owner**, in that chat. It cannot message anyone else, read the owner's other chats,
  see their contacts, or join a group. WhatsApp refuses any of that outright.
- It is official and runs on the owner's own number: no extra phone, no risk of a ban.
- Messages in that chat are **not end-to-end encrypted**: they pass through a Meta service on the way here. Never
  send secrets, tokens or passwords into it.

To read or answer in the owner's other chats or groups, or to message someone else, this is the wrong tool: that is
the **WhatsApp number** card (unofficial, a linked device) and its `whatsapp` CLI, if the owner has connected one.

The API key stays in the gateway process: there is no variable to curl with, everything goes through the
`whatsapp-agent` CLI on your PATH.

## Setup (do this when no agent is connected yet)

1. In WhatsApp on the phone: `Settings` → `Agents` → `Add agent`. A name and, if they like, a photo.
2. Open the agent's chat → `Chat info` → `API key`, and copy it.
3. Paste it onto the **WhatsApp Agent** capability card.
4. Under Automations, switch on **Your agent on WhatsApp**, then write to the agent from WhatsApp.

If Settings has no `Agents` entry, the feature has not reached that account yet: WhatsApp is rolling it out by
country. An account holds up to five agents. A key stops working when it is regenerated, when the agent is removed,
or when WhatsApp is reinstalled; the card then says so, and the fix is a fresh key from `Chat info` → `API key`.

## Commands

- `whatsapp-agent send <text…>`: message the owner in the agent chat. Use it to tell them something outside a
  conversation they started: a scheduled report, "the build finished", an alert.
- `whatsapp-agent send-file <path> [caption…]`: send them a workspace file. `.jpg`/`.png` arrive as a photo (5 MB),
  `.mp4` as a video, audio as a file to play (WhatsApp agents cannot send voice notes), `.webp` as a sticker, anything
  else as a document (16 MB). Only photos, videos and documents carry the caption.
- `whatsapp-agent download <mediaId>`: save a photo, voice note or document the owner sent (the id arrives on the
  event as `extra.attachments[].id`) and print the saved path. WhatsApp keeps them 30 days.
- `whatsapp-agent status`: the connected agents, and whether each has heard from its owner yet.

An agent learns who its owner is from the first message they send it. Until then `send` answers that it has no one
to write to: ask the owner to write to the agent once.

## Being written to

When the owner writes in the agent chat, an automation on the WhatsApp Agent source wakes you, marks the message
read and shows "typing…" while you work, and **sends your reply for you when you finish**: just answer, do not also
send it with the CLI. Use the CLI for what the reply cannot carry, a file.

The event's `content` is what they wrote, or a marker like `[voice note]` or `[file: invoice.pdf]` for a file, with
its id in `extra.attachments`. `extra.replyTo` is the message they quoted (`author: "you"` when it was yours).
`history` holds the chat's recent messages, yours marked `self`. Every message in this chat is from the owner.

## Writing for WhatsApp

Read on a phone. Short paragraphs, bare URLs, no tables or headings. Markdown does not render: WhatsApp's own marks
do (`*bold*`, `_italic_`, `~strike~`, ` ``` `-fenced monospace), in moderation; a stray `**bold**` is converted. One
message holds 4,096 characters, and a longer answer arrives as several.
