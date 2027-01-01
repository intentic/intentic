# Automations, posts and actions, and extensions

## Automations

An **automation** is work that starts by itself. Every kind is said on three axes, **When**, **Runs** and **Lasts**,
and the Automations view lists them all in those words: the saved ones, and on its **Conversations** shelf the watches
and loops conversations armed on themselves (each with Open and Stop).

| Kind | When | Runs | Lasts | Started with |
| --- | --- | --- | --- | --- |
| saved automation | a schedule, an event (a webhook, a workspace moment), an arrival through a connection, or a condition its check waits on | a new agent, a conversation it names, or only a notification | once, until it fires, or forever | `automations propose`, the Automations view |
| watch | a condition: a check command | this conversation | until it fires, a day at most | `mcp__watch__start` |
| loop | until done | this conversation, round after round | until its goal is met or a ceiling stops it | `agents loop`, a composer's loop |
| gated chain of steps | a pipeline calls its gate | a chain of steps | every call | the Workflows extension |

Saved automations are kept in `.intentic/config/automations.json`. A conversation's watches and loop are kept on it.
Which role each run wears: `roles-and-models.md`. How their runs share one card: `agents-board.md`.

### Proposing a saved automation

Propose one with `automations propose`. The owner approves it on a card (under Comfort it is switched on at once,
recorded as the guardrails' yes). Never write `automations.json` yourself, and never send the owner to build one you
could have proposed. One with a check is a watch that outlives the turn: the check runs with no model, and only when it
passes does anything wake.

**Something arriving (mail, chat, CI)**: a listener, not a guard that polls the same service:

```
automations propose <id> --on google --event mail --from someone@example.com --rung high \
  --as <role> --note "…" --prompt "…" --why "…"
```

`automations sources` lists the providers this sandbox can listen to (each connected extension declares its own:
`google`, `microsoft365`, `slack`, `discord`, `telegram`, `whatsapp-agent`, `whatsapp`, `imap`, `ci`…) with their
`--event` values and whether they take `--from`. `--channel <id>` narrows to one channel, label or folder.
`--mentioned` to what is addressed to the agent. `--from <sender>` (repeatable) admits only those senders. A listener
starts a new agent per arrival and hands it what arrived. Chat arrives at once, Gmail within about a minute, and a
sandbox on the owner's own computer stays awake for it. `--max-delay <30m|2h>` lets mail wait that long instead, so the
sandbox may sleep and wake to look (`automations sources` marks the events that can). A source
nobody waits on for an answer (`ci`, `phone`) may go elsewhere with `--target`: a conversation, `notify`, or
`assistant:<address>`, that person's own assistant, whose answer is sent to their devices.

An automation that starts a new agent is a job on Agent ▸ **Jobs** (`automation-<id>`), and runs on the model level
the owner puts it on, stepping down that level's models as the Jobs page does. `--rung <low|medium|high|id>`
puts it on one (a new one starts on `medium`). `--model provider/model` (repeatable) is only for an automation that
needs exactly those models: it goes on the level that holds just them, made and named after it when none does.
`--keep-separate` opens each agent it starts kept separate: its changes wait on its card for **Accept**, on a hands-off
sandbox too. The owner changes it under **Finished work** on the automation's page, and only there is it taken off.

**Another service's webhook**: `automations propose <id> --webhook --prompt "…" --why "…"` fires on a POST to
`/automations/<id>/fire` with its token (shown on the Automations view once approved). `--signed <scheme>:<SECRET_NAME>`
(`github`, `linear`, `sentry`, `stripe`, `standard-webhooks`) also requires a valid, recent signature made with that
stored secret (ask for it with `secrets ask` first). A redelivery answers `duplicate` and wakes nothing, and
credential-named keys in the body are masked. `--sender <path>` says where the body names who caused the call (GitHub's
own calls say it already). The webhook answers `receipt`: `queued`, `duplicate` or `ignored`.

**Something out in the world, later** (a package version ships, a repository releases, a page changes):

```
automations propose <id> --watch npm --with package=bun --with 'range=>=1.4.3' --until first-fire --note "…" --prompt "…" --why "…"
```

(or `--watch github-release --with repo=owner/repo`, `--url … [--select <regex>]`, `--guard '<cmd>'`). `automations
kinds` lists the watch kinds installed extensions check and the `--with` parameters each takes. The check runs every
few hours (`--every`, 6h by default, or `--cron`), and when it passes it wakes this conversation (`--target here`, the
default), only notifies (`--target notify`) or starts a new agent (`--target new`, with `--rung …`). `--fire-on change`
fires only when what it sees moves. `--expires 30d` gives up and says so. `--as <role>` names the role its wakes wear (a
card's id, `full-access`, or `no-accounts`, the default). `automations check --watch … --with …` (or `--url …`) shows
what a source sees today. `automations` lists what runs, `automations show <id>` one with its recent runs.

A watch on something inside a day (a CI run, a deploy) is `mcp__watch__start` with a cheap check command, then end the
turn.

### Blocked senders

Everything that arrives from outside (an issue, a pull request, a mail, a chat message, a CI run, a webhook's call) is
recorded with what it came in as: `github.account=123`, `mail.address=…`, `webchat.visitor=…`. A **block** names such a
value, and the sandbox then starts no agent by itself on anything that carries it, comparing the values with no model.
What a person presses still runs.

- A conversation started on such an input has the tool `mcp__blocks__flag`, which blocks one of its own input's values as
  `spam` or `harmful`.
- `blocks` lists what stands, `blocks input` what this conversation was given, `blocks add <name=value> --spam|--harmful
  --why "…"`, `blocks lift <id> [--hand-over]`, `blocks check <name=value>` for a script that reads its own input.
- An agent's block on one sender ends after 30 days, on a value many share (a domain, a network) after 24 hours. It never
  holds somebody who works here: the owner, a member, a contact, whoever writes to the repository, a sender an automation
  names. Five new senders of one service flagged within an hour stop every new sender there for a day.
- The owner sees them all in the Automations view, on **Blocked**, and keeps, lifts or hands over from there.

### Backlogs: a long list in batches

A **backlog** is a list that arrives faster than one run gets through (another project's commits, articles, videos). One
chat takes it a batch at a time, each batch in a fresh session, and the list keeps what came of every item: `done`,
`nothing` to do, or `ask`, a question for the owner.

- `backlogs` lists them, `backlogs show <list>` its items, `backlogs add <list>` takes new ones as JSON lines (an id already
  there is passed over), `backlogs settle <list> <item>… done|nothing|ask --why "…"` records one (`backlogs --help`).
- `manage backlogs.save` makes one: its `brief` (what to do with an item), `batch` and `order` (`oldest` first unless said).
- The owner sets its pace on its card on the Agents board: **Off**, **Daily**, or **Keep going** until stopped, for a number
  of batches, until a time or until a month is done, and may keep it to one source. Questions of all its batches share one
  card in Attention, and a yes goes first in the next batch.

### What was found waits for the night

Problems extensions find (issues, vulnerable packages, errors in production) start their agents together, at 02:00 unless
the owner says otherwise; a failed pipeline, a pull request, malware or an outage starts one at once. What waits stands in
**Up next** on the Agents board, where the owner leaves one out, changes the hour or presses **Start now**. The same hour is
under Sandbox ▸ Agent ▸ Finishing.

### Loops, fan-outs and chains of steps

A **loop** repeats one conversation's prompt in fresh sessions until it is done: from a composer, or
`agents loop '<prompt>' [--until '<command>'] [--on <handle>|self]` (`agents loop --help`). Each round says whether it
is done and, for a list, how many `remaining`. Zero, or `--until` exiting 0, ends it, as do its round, stall and spend
ceilings (`--max`, `--stall`, `--spend`). Rounds land, or are held, by the land policy. `agents ls` and `agents show`
say which round it is on. `agents loop --stop <handle>` makes the round in flight the last. A conversation whose turn
stopped on a large context carries itself on as `contextContinues` allows. `agents continue <handle>` does it once.

A **chain of steps** (a designed workflow) runs one session per step, each handing its declared output to the next.
Every sandbox runs and stops them from the board. Designing them, and saved loops, is the Workflows extension's,
installed from Sandbox ▸ Extensions ▸ Browse. A script of subagents you write yourself is a **fan-out**
(`mcp__subagents__fanout`, `roles-and-models.md`).

Held automation wakes, waiting for the owner, are cards in **Attention** on the Agents board, answered there. Runs that
are booked stand under its **Up next** as drafts to read.

A job that watches something live and wants the owner's answer within minutes raises an **alert**: `alerts raise
<file.json>` (the words to send, up to four choices or none for an empty field, the minutes it stands, and `otherwise`, what happens if nobody
answers), `alerts wait <id>` (exit 0 answered, 1 skipped, 3 still standing: call again, 4 out of time, 2 no verdict: do
nothing), then `alerts done <id> "…"`. At most three are open at once. What can wait an hour is not an alert. A reply to
an X post can name the account in `delivery` (`alerts --help`): then the sandbox sends the answer itself within seconds,
and the job sends nothing and never calls `done`.

## Posts and actions

What the owner says yes to before it happens: posts to publish (X, Reddit, Discord, YouTube…) and any outward-facing or
irreversible action (a booking, a payment, a message sent as the owner, a deletion). Prepare one with the `approvals`
skill, present in every sandbox: one JSON file per item in `.intentic/config/approvals/`. All of it is on the
Agents board: one waiting is a card in **Attention**, where the owner reads, edits, schedules, approves or rejects it. An
approved one counts down ten seconds on that card, with **Hold back**, and one with a later date is a row in **Up next**.
What was done is the folded **Posts & actions** panel in **Finished**.

## Extensions

**Extensions** add connectors, channels (Slack, Discord, Telegram, WhatsApp…), viewers, tools and skills, found and
installed on Sandbox ▸ Extensions (**Browse**, or **Add** for a new one, an extension from git or a Claude plugin from git). WhatsApp
comes as two cards: **WhatsApp Agent** (`whatsapp-agent`), WhatsApp's official Agents feature, is the owner's own chat
with the agent. **WhatsApp number** (`whatsapp`), an unofficial linked device that risks a ban, reads and answers a
number's chats and groups and is installed on purpose. Someone who only wants to talk to the agent from WhatsApp wants
the first.

An extension from a registry updates itself by default: checked every six hours and whenever Extensions is opened, a
release that asks for no new powers and fits this sandbox's version installs by itself, is watched for a minute and put
back if it breaks. One that asks for more waits for the owner, with the reason on its page. **Update automatically**
over the lists sets this for all. On the Advanced side, an extension's own **Updates** section (**Notify**,
**Agent-prepared** or **Auto**, and **Switch off if flagged**) answers for itself. A baked extension updates with the
sandbox.

**Changing an installed extension** (a page under `/ext/…`, its panel, tools or skill): edit its source checkout under
`/work/extensions/<name>` (`extension list` names each), never the installed copy in `.intentic/local/extensions/`,
which runs live and the next update replaces. Build there, then `extension dev <name>` so the sandbox runs it and the
owner sees it on reload (`extension reload <name>` after a later rebuild, `extension dev <name> --off` goes back). A
baked extension's source is the intentic repository's `_extensions/<name>`. With no checkout in the workspace, ask the
owner for one: a clone made in your conversation does not land. Pushing to the extension's repository publishes it:
ask first.

**An extension that starts agent work** (a button on its page, a queue its backend works through) starts the run with
`POST /agent` on its own token, never through a webhook automation whose token a person copies in. Declare
`"permissions": { "daemon": ["POST /agent"] }` and the job under `contributes.modelRoles`, then send
`{ "conversationId", "prompt", "title", "isolated": true, "unattended": true, "job": "<its id>" }` (a new
`conversationId` opens a conversation). The run uses the sandbox's models and limit on the level the owner gave
that job on Agent ▸ Jobs. A model, provider or account the body names is dropped. A Node backend calls
`api.daemon.json("/agent", …)`, or `api.daemon.asCaller(api.caller(request))` to run as whoever pressed (the only way a
model picked in the run button's caret applies). A process in any language reads `INTENTIC_DAEMON` and
`INTENTIC_EXTENSION_TOKEN` and sends the token in `x-intentic-extension`. An extension that declares a daemon route
waits for the owner's **Approve**, even under Comfort. A process preview (`preview: true`) is open to anyone with its
address unless the owner limits previews to members (Access ▸ Ways in ▸ Previews), so put a button that starts runs
behind the backend's `/x/<id>` routes, which the sandbox's sign-in guards.

Extensions hand the editor their findings (`api.inbox.register`, listed in the Inbox, the owner's also on one card in
Attention) and their asks (`api.asks.register`, cards in Attention on the board). The `inbox` server gives agents the findings (`findings`, `brief`).
