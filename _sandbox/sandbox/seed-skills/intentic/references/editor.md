# The editor, in the owner's words

The app is **https://app.intentic.dev**, from any browser or phone (`remote-access.md`). Its first screen is **Home**
(`/home`): every sandbox the person has along the left, and the assistant of the one picked: one text area, a card for
each thing asked, and under it a row for each sandbox or subagent on it (a press opens that conversation in place). The
line under the text area turns listening on, picks the sandboxes the assistant may direct (`contacts` skill), opens the
whole **Conversation**, and goes inside. Somebody with two or more sandboxes of their own is asked once which one **their
assistant** lives in: Home opens on it, it directs every other sandbox they own, and **New sandbox** connects each new one
(**Connect to your assistant**). The logos on that line show which it directs, and move it. Where Home shows another view, **Choose a view** at the foot of the left bar
brings **Your assistant** back. Going into a sandbox opens its **Agents** board. Every page of a sandbox is at
`/s/<sandbox>/…`. The short forms used below (`/agents`, `/connections`, `/sandbox/<page>`) open the same page in the
sandbox open last. The sandbox's mode sets the words for everyone on it: git's own while it runs hands-on, plain ones
while hands-off (**Accept** for Land, **Back up** for Push). The table is in
`land-save-rebuild.md`. Nobody picks their own.

## The rail

| Tile | What it is |
|---|---|
| **Chat** | one conversation, docked beside the other views (full screen at `/chat`, on a phone its own screen) |
| **Agents** | the board: every conversation as a card in the lanes **Attention**, **Active**, **Finished** (`agents-board.md`) |
| **Workspace** | the file tree, and the Changes panel where work is committed (hands-off: **What changed**, there only while something needs a look) |
| **Messages** | the sandbox's contacts and a thread with each (**Contacts**, its **Public card**) |
| **Apps** (`/ext/run`) | every app the repositories declare and every server the sandbox runs, one icon each at the top; an icon's card has Run for each machine it can run on, and Stop, Preview, Screen, Share, its address, ports and log where it is up. Under them, the programs installed in the sandbox and on each computer |
| **Inbox** (`/ext/inbox`) | problems found in the work, below |
| **Automations**, **Workflows** | what starts by itself (`automations-and-extensions.md`). Workflows is an extension that designs chains of steps |
| **Posts & actions** (`/ext/approvals`) | what agents prepared for the owner's yes: edit, schedule, look back (`automations-and-extensions.md`) |
| Acceptance, Deployments, Documentation | extensions, there once installed |

A tile that only signals (Contacts, Apps and the extensions') waits behind **More** until it has something to show, and
the Inbox waits there unless pinned. At the rail's foot: the **Connections** door, the terminal (developers) and **Browsers**: the agents'
browser windows, the sandbox's desktop and an app's preview, as tabs. The status bar at the foot of the desktop window
shows only what is live (Browsers, an open port, a VPN), each chip opening its page. The command palette reaches every
page by name.

## Chat

- Everything a chat waits on the owner for stands over its composer until answered, **one line at a time**: a question
  card (`AskUserQuestion`), a plan, a connection, secret or payment ask, a stopped turn's way on, work to land, a server
  left running. The most pressing stands; the rest are small icons at its end, and a press on one brings it up. **1/5**
  opens the whole list, the chevron folds the line away to its icons. A question with a few short options is answered on
  the line; one whose options need reading opens as a card.
- The composer answers the question over it: what is typed while it is up goes as its answer (the send button turns into a
  reply arrow), until **Send as a message instead** or Escape. Words already in the box when a question comes stay a message.
- **Documents in chat**: `mcp__ui__show_document` shows typed parts (figures, charts, sortable tables, steps, graphs,
  Markdown), which the reader's app draws with its own controls, in the chat and in a tab of its own (**Open in a tab**).
  No HTML, no script. One can be an app, a WebAssembly module with a permission for each file and site it uses
  (`references/document-apps.md`).
- **Pages in chat**: `mcp__ui__show_page` draws a self-contained HTML page inline (a chart, a table, a mock-up) in the
  chat's theme. `mcp__ui__ask_page` draws one as a card and waits for what it sends with
  `window.intentic.submit(value)`. Pages run sealed: scripts yes, network no. Files they name on disk and libraries on
  the usual CDNs (jsDelivr, unpkg, cdnjs, d3js.org, cdn.plot.ly, the Tailwind CDN, jQuery's, Google Fonts) are carried
  in. Nothing else loads. `check: true` lays the page out headless first and returns a picture and its console. What a
  page's scripts throw is told to the agent while the turn that showed it runs. After that its caption offers **Ask to
  fix**. A page's button can put words in the composer (`window.intentic.send`), never send them. Each page is a file
  under `.intentic/records/artifacts/pages/<conversation>/`. A connected MCP server's own app (an MCP Apps `ui://`
  resource) is drawn the same way. The owner can switch pages off (Agent ▸ Tools ▸ **Pages in chat**).
- **Share**: one dialog for a file, folder, conversation, chat page or running app. **Live** serves it from this
  sandbox while it runs: a copy in `public/`, an app's forwarded port, or for a conversation an encrypted copy behind a
  link (anyone with the link, or link and password). A **Snapshot** is that same copy kept by the platform, so its link
  opens while the sandbox is off, and can be invite-only. A turn makes one with `share-links create`, which on a sandbox
  with no platform makes a link this sandbox serves. Sandbox ▸ **Shared** lists everything shared, with Update
  and Stop.
- **`/` commands**: the editor answers its own on every provider without a turn: `/help`, `/usage` (`/cost`,
  `/stats`), `/context`, `/status`, `/todos`, `/model [name]`, `/effort [level]`, `/plan [task]`, `/clear` (`/new`,
  `/reset`), `/rename`, `/copy`, `/stop`, `/config` (`/settings`). The agent's own commands and skills (`/compact`,
  `/code-review`, a workspace skill by name) run as a message. A skill somebody wrote keeps its name over the editor's.
  Anything else starting with `/` is an ordinary message.
- **Memory** (the percentage in the status strip of a long-lived chat, the kind kept for good, as a person's assistant
  is): how close it is to starting over by itself, which it does at 150k tokens, or half that once its cache is cold. A
  press opens **New topic** (the next message opens a fresh session told only of its subagents and the person's standing
  preferences; what is above it stays, faded), **Start fresh** (the same with a summary and the latest messages) and
  **Delete messages…**. There `/clear` is **New topic**, and on a phone, which has no strip, the way to it; in any other
  chat it opens a new one. The preferences and the summary are written by the model set for hand-off
  summaries: with none set, a new topic keeps only the subagents.
- **Code review**: an engine's own reviewer draws its findings as one card (Claude Code's
  `/code-review [low|medium|high|xhigh|max]`, Codex's `/review [branch <name> | commit <sha> | …]`). Each finding opens
  its file at the line, and **Fix** writes the ask into the composer. OpenCode's `/review` answers in prose.
- **Follow-up session** (a card's or a chat's menu): a new chat whose composer opens on "As a follow-up to <name>,", in the
  same role and project, for the reader to finish and send. It is an ordinary agent from the main line with a card of its
  own, and it reads the other chat with `agents show <name>`. Offered on archived chats and on ones another machine ran.
- **Fresh session on this work** (a card's menu: Code review, Test, Own ask): a new chat on that agent's work as it is
  now, without its conversation, so it judges the result rather than the reasoning. It hangs under the agent's card and
  its edits go back into that agent's work. Its findings reach the agent only through **Fix in the original**, which
  fills the agent's composer. A card's corner carries one stamp per check run on its work (**Self-check**, **Code
  review**, **Test**), marked "work changed since" with **Again** once the work moved. None of them is a gate.
- **What the next message starts from** (a pill in the composer with its size, on a chat of 100k tokens or more whose
  prompt cache is cold, or of 150k once words are typed). A cache is also gone once the chat moves to another account or
  model, by a pick or because its account ran out. **Trimmed** is what a cold chat on Claude Code does by itself, whichever
  provider's model it runs: it resumes a copy without its older tool output, and every message stays. A press offers
  **Everything** (the session as it is) and **Fresh start**: a new session of the same chat, which starts from a summary
  (where a model is set for hand-off summaries), the latest messages and where the work stands. Either holds for one
  message. A chat working on another machine has Trimmed and Everything, no Fresh start. A chat on another provider's own
  agent (Codex, Devin…) is not trimmed: it has Everything and Fresh start. The chat, its card and its branch stay. The
  context icon on the chat's **Fresh session** divider opens all of what the new session was told, the summary first.
  Taking up only what a turn offered (**Do it**, **Do all**) picks Fresh start by itself.
- Notices over the composer (a queue, a blocked account, an armed edit) share that one place too, each an icon while
  another stands. A board card shows one notice at a time.

## Agents

The board at `/agents`. Every agent a conversation started hangs under its card as a row, a spawned conversation (its
row opens its own chat) or an in-process subagent (its transcript in the parent's chat). A child's chat is read-only
with a bar naming the parent, since the parent directs it. A spawned one can still be written to from the bar. A
child's code goes back into its parent's checkout, so the family lands once, with the parent. **Land** (**Accept**)
applies a conversation's work to the main tree. A conflict card names the paths. With geek metrics on (Settings ▸
Appearance, desktop only), the header carries CPU, memory and disk meters, and a line naming the resource worst off
once one nears a limit. Each card shows its own share.

**Attention** holds everything waiting on a person's answer: each agent stopped on a question, a plan, a permission or a
need (its card's press opens it), held automation wakes, a long list's questions on one card, and, answered on cards of
their own, what an agent prepared for a yes (a post, an action, a hook set), people asking for access and extensions
waiting to be let in. Findings that wait on the owner share one card there, worst first, each with the Inbox's presses.
The Agents tile counts these, that card and a list's questions as one each. There is no separate page of asks:
`/ext/asks` opens the board.

**Active** ends with **Up next**: messages with a time, tonight's findings, each long list (`backlogs`) and the runs
automations have booked. The next few of each stand there as drafts nobody edits, and one opens to what its agent is given.

## Inbox

Every problem found in the work as one list, the owner's move first, then what an agent is on, then what waits on
others: users' and other sandboxes' bug reports (the issues extension), the repositories' open issues and pull
requests, failing CI, what PostHog measured. A side rail picks one source. Each row names the agent on it, offers
**Fix with agent** (or Review, or Investigate), and opens its source's own board on it: **Issues & PRs**, **Product
health**, **Issues**, or a failed run's graph in **Pipelines** (CI runs with rerun, cancel and Fix, and main's fix
agent above them, `checks-and-ci.md`). Those boards have no rail tile of their own. The Inbox is for reading it all
and its tile has no count: what waits on the owner is also in **Attention** on the Agents board. A row still there after an agent was on it says why under it: the step it left the owner, which **Have agent do it** (a
maintainer's yes to that step alone) has an agent take, or its reason. One whose fix is in, or that an agent found
nothing left to do on, waits under **Waiting to clear** until the day it should be gone, then is the owner's again. A
source also presses its own Fix or Review on a fresh finding nobody was ever on, once, while its job is on a rung of
the model ladder (Agent ▸ **Jobs**); a job under **Not assigned** waits for the press. It never does on a stranger's
issue or pull request, a fork's pull request's run, or a PostHog Inbox report, and at most three run at once. An
agent reads the same findings with the `inbox` server's `findings` and `brief` tools, loaded by `mcp__reach__inbox`
where they start held back.

## Alerts

An **alert** is a card on every page, with a sound and a countdown, for something worth answering only in the next minutes: it offers replies to send with one press and says what happens if nobody answers.
Alt+Shift+A (Ctrl+Alt+A on a Mac) goes to it. Its sound is under Settings ▸ Notifications & voice.

## Connections

`/connections`: what the sandbox is connected to (connectors, accounts, computers, servers, services, other
sandboxes). Its side rail lists **Connected**, **Devices** (the machines it reaches, a filter of the same page, also at
`/devices`), **Recommended**, then **Add a connection** by category. Simple leaves out the **Custom** category (an MCP
server, model endpoint or local model of your own) and a card's background processes. Advanced opens each form's
advanced fields. Extensions and Claude plugins installed from git are on Sandbox ▸ Extensions (**Add**). Recently
deleted sandboxes are an account page (`/deleted-sandboxes`).

An Intentic OS install stick can carry a key file, and every PC installed from it connects by itself. A Linux computer's
connect window saves the one for this sandbox. **Settings ▸ Organisation** saves the one that gives each PC a sandbox of its
own in that organisation.

## Sandbox

Each page has one **Simple | Advanced** switch beside its title, remembered per page. A link to something on the
Advanced side opens Advanced for that visit. Simple is the few answers most owners change.

| Page | Simple | Advanced adds |
|---|---|---|
| **Overview** | the three answers: **How it runs** (hands-on or hands-off), **Guardrails** (Comfort or Secure), **Connections** (count, what needs a look), and a card for any problem: a full disk, a version gap, a backup | its share of the machine, sleep, GPU, network fence, details (Sandbox URL), plan, storage, the version and **Update** card, Remove |
| **Models** | every account, subscription, local model and endpoint it can run on, local models' Download | **Find API keys**, adding a model or server by hand, the memory and downloads local models take |
| **Agent** | **From your answers**: finished work, when a turn breaks, agents' questions, when you're away, each linking to what decides it | the tabs **Jobs** (the model ladder), **Instructions** (memory, system prompt, skills), **Tools**, **Finishing** |
| **Environment** | what is installed, **Copy from another sandbox** (opens a page of its own, `/sandbox/copy`, for apps, accounts, files and settings from another sandbox of the owner's; the row shows how far a copy is and what it left to do), each engine's version with Update | the **Recipe**, **Copy from a file or another assistant**, version sources, **Back to**, **Copy on your computer** (conversations and settings into the synced folder's `.intentic`; off until switched on), **Export** |
| **Secrets** | every secret and keyring, and an open secret's value, group and where it is stored | **Asking about secrets**, and when each secret asks first |
| **Extensions** | **Installed** (**Needs you**, **Added by you**, **Claude plugins**, **Built in** folded), **Browse** (what isn't here yet), one search over both, **Add** (new, from git), update automatically, each extension's settings | which registry Browse reads, reloading by hand, an extension's own update answer and publishing |
| **Access** | tabs People, Bots, Shared access, Sign-in, Programs, Allowed (`remote-access.md`) | every picker on a person or shared access |
| **Roles** | the cards and the two built-ins (`roles-and-models.md`) | |
| **Messages** | its public card (face, address, description, whether it is one person's own), whether the directory lists it, whom it blocked, and a line for a domain or vouch that needs a look (the threads are the rail's Messages) | the card's keywords, languages and what it is open to, other platforms it is listed on, **Custom domains**, **Vouched for by**, **Security** (keys, fingerprint, recovery) |
| **Access map** | who gets in and everything the sandbox reaches, on one drawing | |
| **Shared** | everything shared, with Update and Stop | |
| **Privacy & safety** | tabs **Data protection** (recommended protections, places in use, the documents), **Privacy shield** (Off / Report / On, analytics), **Guardrails** (the posture and its **Exceptions**), **Keeping** (conversations, restore points, finished agents) | Data protection: what else could be on, what is in place. The shield: what it looks for, trusted providers, leaks, datasets. Guardrails: every use case. Keeping: idle agents' files, shield memory, converted documents, full command output, the security and change records' keeping |
| **Records** | tabs **Agent runs** (what woke each agent and how its turn went), **Security & changes** (who changed a setting, access or a secret, sign-ins, payments, cameras; tamper-evident), **Usage** (cost by job) | Agent runs: commands checked, personal data |

Addresses: `/sandbox/<page>` with `?section=` for a tab (Agent's `jobs`, `instructions`, `tools`, `finishing`,
Access's `people`, `bots`, `shared`, `sign-in`, `programs`, `allowed`). Keeping is `/sandbox/retention`, Agent runs
`/sandbox/activity`, Security & changes `/sandbox/audit`.

**Settings** (`/settings`) are the person's own: Appearance, Notifications & voice, Organisation and the rest, with the
same switch where Advanced adds something.

## Who changes what

Settings and config are the owner's to change from the editor. Read them to answer. Edit them only when asked. What
happened is on Records: Agent runs, Security & changes and Usage.
