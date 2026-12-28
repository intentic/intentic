---
name: slack
description: Read, post, react and search in the connected Slack workspace, open files sent there, and set up the app. Use when asked to send a Slack message, read a thread, open a Slack file or list channels.
---

# Slack (connected)

Authenticated with a bot token in `$SLACK_BOT_TOKEN`. Talk to Slack's Web API with `curl`.
Base URL: `$SLACK_API_URL` (it stands in for https://slack.com/api), Auth header: `-H "Authorization: Bearer $SLACK_BOT_TOKEN"`.

Slack always answers HTTP 200; the real result is `.ok` in the body. Check it: `| jq '.ok, .error'` on
anything that looks wrong. IDs (`C…` channel, `U…` user, `T…` team) come from the list commands below; a
message is addressed by its channel plus its `ts`.

## Setup (do this when the app isn't installed yet)

Don't write a manifest for the user: raise the Slack card for them (the `capabilities` skill). Its **Create the Slack
app** link opens Slack's app creation with this integration's manifest already filled in (the bot scopes, the events,
Socket Mode and Interactivity), and its steps walk the rest: **Basic Information → App-Level Tokens → Generate** with
the `connections:write` scope (the `xapp-` token), **Install App → Install to Workspace** (the `xoxb-` token), and
paste both onto the card, whose Test checks the bot token before saving. Finally the user invites the bot to each
channel it should see: `/invite @intentic`. For the team to hand the app work by mentioning it, the owner switches on
the **Team assistant on Slack** automation (Automations, under the suggestions).

**On a cloud sandbox** (one Intentic hosts, which sleeps when nobody uses it) a Socket Mode app is only heard while the
sandbox is awake. There `/work/.intentic/local/runtime/extensions/intentic.slack/app-setup.json` exists: hand the person
its `createApp` link in place of the card's (`jq -r .createApp` on that file). It creates the same app with Socket Mode
off and its events and button presses sent to `requestUrl`, which wakes the sandbox. The steps are then: create the app,
**Install App → Install to Workspace** (the `xoxb-` token), **Basic Information → Signing Secret**, and paste both onto
the card; no app-level token is needed. An app already on Socket Mode there keeps answering while the sandbox is awake;
to switch it, in its settings turn **Socket Mode** off, set the **Request URL** under **Event Subscriptions** and under
**Interactivity & Shortcuts** to `requestUrl`, and paste its Signing Secret onto the card.

An app made from an older manifest lacks three things the card's has: **Interactivity & Shortcuts** switched on
(without it, the Stop button on a status card shows an error), the `member_joined_channel` event (the hello
when it is invited to a channel) and the `files:read` scope (without it, no file can be opened). The first two are
toggles on the app's dashboard; Socket Mode needs no request URL. A scope is added like this, by whoever manages the app:

1. api.slack.com/apps → the app → **OAuth & Permissions → Scopes → Bot Token Scopes → Add an OAuth Scope**: `files:read`.
2. Higher on the same page, **Reinstall to <workspace> → Allow**. Slack grants a new scope only at this step.
3. The `xoxb-` token normally stays the same. If Slack shows a different one, that one goes on the Slack card.

Confirm it landed: `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/auth.test" | jq '{ok, team, user, user_id}'`

## Common commands

- List channels the workspace has (add `types=public_channel,private_channel` for private ones the bot is in):
  `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/conversations.list?limit=200" | jq '.channels[] | {id, name, is_member}'`
- Read recent messages in a channel:
  `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/conversations.history?channel=<CHANNEL_ID>&limit=20" | jq '.messages[] | {ts, user, text, files: [.files[]? | {id, name}]}'`
- Read a thread (`<THREAD_TS>` is the parent message's `ts`):
  `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/conversations.replies?channel=<CHANNEL_ID>&ts=<THREAD_TS>&limit=50" | jq '.messages[] | {ts, user, text, files: [.files[]? | {id, name}]}'`
- Post a message (drop `thread_ts` to post at channel level):
  `curl -s -X POST -H "Authorization: Bearer $SLACK_BOT_TOKEN" -H "Content-Type: application/json; charset=utf-8" -d '{"channel":"<CHANNEL_ID>","thread_ts":"<THREAD_TS>","text":"hello"}' "$SLACK_API_URL/chat.postMessage"`
- React to a message (a shortcode, no colons):
  `curl -s -X POST -H "Authorization: Bearer $SLACK_BOT_TOKEN" -H "Content-Type: application/json" -d '{"channel":"<CHANNEL_ID>","timestamp":"<TS>","name":"white_check_mark"}' "$SLACK_API_URL/reactions.add"`
- Resolve a user id to a name:
  `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/users.info?user=<USER_ID>" | jq '.user | {name, real_name, tz}'`
- DM a person (open the conversation first, then post to the returned channel id):
  `curl -s -X POST -H "Authorization: Bearer $SLACK_BOT_TOKEN" -H "Content-Type: application/json" -d '{"users":"<USER_ID>"}' "$SLACK_API_URL/conversations.open" | jq '.channel.id'`
- Link to a message (handy when reporting what you did):
  `curl -s -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/chat.getPermalink?channel=<CHANNEL_ID>&message_ts=<TS>" | jq -r .permalink`

## Opening a file someone sent

A file is opened by its id: `extra.attachments[].id` on the event that woke you, `[file: <name>, id <FILE_ID>]` in its
`history`, `files[].id` in the reads above. One without a name comes from a Slack Connect channel, which Slack describes
only when asked. This asks what the file is, then fetches it:

```sh
id=<FILE_ID>
info="/tmp/$id.json"
curl -s -o "$info" -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_API_URL/files.info?file=$id"
jq -c '{ok, error, needed, mimetype: .file.mimetype, size: .file.size}' "$info"
url=$(jq -er '.file | .url_private_download // .url_private' "$info") &&
  curl -s -o "/tmp/$id-$(jq -r .file.name "$info" | tr / _)" -w '%{http_code} %{size_download} %{filename_effective}\n' \
    -H "Authorization: Bearer $SLACK_BOT_TOKEN" "$SLACK_FILES_URL${url#https://files.slack.com}"
```

The last line is the download's status, its bytes and where it was saved: `200` and the `size` above it, and that is the
file. A refused download need not look like an error: Slack redirects, or answers `200` with its HTML sign-in page, and
curl saves either under the file's name.

- `"error":"missing_scope","needed":"files:read"`: the app was made before it asked to read files. Setup has the three
  steps that add the scope; only someone who manages the app in Slack can take them.
- `file_not_found` or `access_denied`: the app cannot see that file, as when it is not in the channel it was shared in.
- A `url_private` on another host than `files.slack.com` is a file kept outside Slack: an ordinary link, which this
  card's credential does not open.

## Writing for Slack

What you post with curl's `text` is **not** markdown: it is `mrkdwn`. `*bold*` (single asterisks), `_italic_`,
`~strike~`, `` `code` ``, ```` ```block``` ````, `> quote`. Links are `<https://url|label>`, a person is `<@U123>`, a
channel is `<#C123>`. Headings, tables and `[label](url)` do not render there. To post standard Markdown yourself,
send it as a `markdown` block instead: `"blocks":[{"type":"markdown","text":"## Heading\n| a | b |\n|---|---|"}]`
(12,000 characters at most), with a short plain `text` beside it for the notification. Keep replies short and
thread them.

## Being mentioned

When a message is addressed to the app (an @mention, a DM, or anything in a thread it works in), the gateway
wakes an agent conversation and **posts your reply into that message's thread for you**: just write your
answer, in standard Markdown (Slack shows it as written, tables included), and never post it yourself with curl
as well. While you work, a status card in the thread shows your steps and checklist, with a Stop button (or,
when the owner chose Slack's own streaming, your steps stream into the answer and a ⏹️ reaction on the request
stops you), so don't narrate each step. Use the commands above to act *elsewhere*: react, post to a different channel, DM someone.

Each thread is one continuing conversation: replies in it reach you with no new mention, and one sent while you
work arrives in the same turn. The event's `thread` field is the thread's root `ts`; post anything else into the
thread with `thread_ts` set to it.

Notes: `not_in_channel` means the bot hasn't been invited — ask the user to `/invite @intentic` there.
`missing_scope` names the scope the app lacks (`needed`); Setup says how one is added.
