# Roles, access, and which model runs what

## What a role is

A role is the job a conversation does, not an agent: any number of conversations can wear one at once. It decides who
a turn is and how it works: which signed-in accounts it speaks through, the folder it starts in, the repositories its
checkout carries, and its system prompt and skills. It can also be put on a model level, which decides the
model its chats open on (below). What a conversation wearing it may reach
(tools, connections, AI accounts, folders) is **access**, not the role: every access that lists the role holds it, the
way a person's or a bot's access does.

It lives in two places, tracked under `.intentic/config/` (its level is neither: that is kept with the jobs', in
`settings.json`):

- **The card** is one entry in `roles.json`, with no prompt text and no limits:
  - `id`, `label`, and `brief`: one line saying what it is for, which new chats are matched against.
  - `capabilities`: the signed-in accounts it speaks through, by id.
  - `workspace.startIn`, and `context.repos`: the nested repositories its checkout holds.
  - `briefing.omit`: notes sent with each message that it goes without.
  - `systemPromptMode`: `intentic`, `claude` or `custom`. Absent follows the sandbox.
  - `harnessProfile`: `strong`, `standard` or `lean` (below). Absent follows the model.
  - `wakeWord`: the name it is called by out loud (below). `voices`: the voice it answers in, by language
    (`{"en": "kokoro/am_michael"}`). A language left out is spoken as Agent ▸ Tools ▸ **Voice** says.
- **The kit** is the folder `roles/<id>/`: `PROMPT.md` is its own system prompt when `systemPromptMode` is `custom`
  (missing or empty falls back to the sandbox's), `skills/<name>/SKILL.md` holds skills only its turns reach, and the
  daemon writes `.claude-plugin/plugin.json` so the kit loads as a Claude Code plugin.

The owner edits both on **Sandbox ▸ Roles** (`/sandbox/roles`, **Add a role**), in four tabs:

- **Speaks as**: name, **What it's for**, **Speaks through**, **By voice** (**Answers to**), and **Voices**: one per language, heard before it is picked.
- **Access**: **Starts in**, and **What it may reach**, the access that holds it with its folders, connections and
  secrets, AI accounts and tools edited in place. Whoever else holds that access is named first, since the change
  reaches them too.
- **Runs on**: the level its chats and each automation wearing it run on, **Carries** (its repositories) and **Runs as**.
- **What it is told**: the system prompt (**Sandbox**, **Intentic**, **Claude** or **Own**), its own skills and
  the notes it may drop.

A sandbox with no `roles.json` has one role, `leon` (**Leon**, called by that name). It is a card like any other: edited
or removed permanently. A sandbox from before roles had names was given it too, under the name its owner had chosen to call
the sandbox by, if any.

A new role holds no access of its own and reaches what the people it works for may. **Limit it** gives it one, named
after it.

### Called by name

A device listens once its reader turns on **Settings ▸ Notifications & voice ▸ Listen for names on this device** (or
Home's **Listen for …**). It waits for the first four named roles of `roles.json`, and only for those its reader may act
through. The name said decides where the words go:

- A name starts a conversation on that role, on its level's model, unless one that answers to that name is under way.
- A conversation answers to the name of the role it wears, else to the first named role in the list. Home's assistant
  answers like that too. Calling another role there starts a conversation on it.
- Replies said back need no name, and go on in the same conversation.
- A question it stops on is asked aloud, several one after another, and answered by voice: an option by its name or number,
  or any other words. A pick on screen counts too.
- What it says back is in the role's voice, else in that of the role that answers for it.

A name that sounds like another role's is refused on Roles. Written into `roles.json` by hand, the first one answers.
A role with a name and nothing else (no `brief`, folder or repositories) is never matched to a new chat by its words.

## What a role may reach

A role's limits are the access that holds it (its **Access** tab, or Access ▸ **Shared access**, where an access's
**Roles held to it** lists them). A conversation wearing it reaches no more than every access holding it allows, whoever
it works for. An access answers the tool shelves (**Files**, **Commands**, **Scripts**, **Web**, **Browser**,
**Subagents**, **Sandbox settings**, and which extensions' tools), the connections and secrets it may spend, the AI
accounts it may run on, and the folders its file tools may touch (**Whole workspace** or **Only these folders**).
`grants request shelf` names the shelves `files`, `shell`, `code`, `web`, `browser`, `delegate` and `sandbox`. The link
is kept on the access, on the history volume, so a conversation that can edit `roles.json` cannot widen its own role.
Only someone who manages people and access changes it.

A turn whose role holds something back can ask with `grants request capability|folder|shelf <what> --why "…"`. The
card offers the roles whose access has it. The person's pick switches the conversation to that role from its next
turn. It is refused outright when the people or bot the conversation works for were not given it.

Enforcement is by absence: a withheld shelf's tools are not mounted, a connection outside reach has its credentials
stripped from the turn's environment, and an account the role does not speak through is never loaded.

**"Make it work inside one project only"**: give the role **Starts in** = the project folder and, under **Carries**,
only the repositories the work needs. Then **Limit it** and pick **Only these folders**: file tools pointed outside
are refused. With **Commands** allowed, a folder fence stops mistakes, not a shell. Turn commands off for a role that
must be fenced in. A conversation started by someone limited to some folders works inside the role's folders AND
theirs. A folder a role starts in shows a person icon in the file tree, opening **Who works in <folder>**.

## The two built-in roles

Every turn acts as a role. Besides the cards, every sandbox has two built-ins, listed read-only at the top of Roles:

- **All accounts** (`full-access`): every connected account. A chat started without a role wears it.
- **No accounts** (`no-accounts`): no signed-in account (site accounts, identities, the owner's own browser).
  Connector credentials stay. Anything unattended that names no role wears it: an automation, a queue, an approved
  action.

Neither is held to an access: both reach what the people or bot the conversation works for may. A guest speaks
through one of its own cards.

## How a role gets onto a conversation

- **By hand**: the composer's **Acts as** pill, or `@role:` in the composer. The pick travels with each message. **New
  agent** starts on All accounts.
- **By routing**: with **Match new chats to a role** on (`roleRouting` on Roles, on by default) and a model on the **New
  chat routing** job, a new chat's first message is read against each card's one line, and the transcript says which
  role it landed on. A pick by hand wins. Never for a guest or an unattended run.
- **Automations** name their own role. A new one starts on All accounts when nothing from outside reaches its prompt (a
  schedule, a workspace moment), and on No accounts otherwise (a listener, a webhook, a watched page, a guard), until a
  person picks. A card an automation or a sender rule wears cannot be removed until they point elsewhere.
- **Subagents** wear their parent's role, whatever the spawn asked for.
- A turn naming a card that no longer exists gets no accounts and no tools.

## A model on their own GPU, or a model server they already run

That is a model endpoint, never a model built into this image: Ollama or LM Studio on the computer hosting the sandbox
is `http://host.docker.internal:<port>/v1` (11434, 1234). Sandbox ▸ Models finds and adds those itself. For anything
else, `capabilities request endpoint --set baseUrl=… --why "…"`. Models inside the sandbox run on its CPU only.

Such a model can take minutes before its first word (a CPU reads 50 to 300 tokens a second). Its turn waits up to 15
minutes for each word, with "The model is reading the prompt" by the composer. A server that is down fails at once.
Past the wait the request is sent again within the turn's time cap, and a turn that ends without an answer waits for
Continue. A fresh conversation, a smaller model or a faster machine is the fix.

## How much of the engine a model gets

As a turn starts, the sandbox settles what its model runs as, and a turn on anything but the full profile says so in
its transcript ("Ran as Lean, …"):

- **Full** (`strong`): the signed-in accounts and subscriptions. Everything this guide describes.
- **Standard** (`standard`): a model endpoint hosted elsewhere and the hosted open-weight providers (Z.ai, Kimi).
  Intentic's prompt even where the sandbox is set to Claude's. Guidance read on demand. No tool search. A skill index
  cut to 200 characters a skill. None of the notes a turn can do without.
- **Lean** (`lean`): a model on the owner's own computer or network (a local model, or an endpoint at
  `host.docker.internal`, `localhost`, a private address or a bare host name), and any endpoint model declaring a
  window under 64,000 tokens or failing the tool-call test. A short prompt of rules, its role and `AGENTS.md`, skills by
  name only. The file tools, the shell, skills and the question card and nothing else (no subagents, fan-outs, pages,
  watches, browsers, desktop or extension tools). The rest of the product is a shell command (`agents`, `secrets`,
  `capabilities`, `environment`, `diagnostics`). A model declaring under 32,000 tokens is refused before anything is
  sent: raise the server's context size.

A lean endpoint turn on the default engine runs on Pi, which talks to the model server in its own protocol. Where Pi
is missing, too old or barred by the privacy shield, it runs on Claude Code with the same lean settings. An engine
picked outright in the composer always runs, except that Claude Code picked on an endpoint counts as the default, so a
lean turn still moves to Pi. Set the model's profile to `standard` to keep it on Claude Code. A turn whose engine
changed opens a fresh session seeded from the record.

The profile can be set on the cards (**Runs as**: Auto, Full, Standard, Lean): on a model endpoint's card (`harness`,
JSON such as `{"profile": "standard", "models": {"<model id>": "lean"}}`), on a local model's (`profile`) and on a
role's **Runs on** tab (`harnessProfile`). A role's answer wins over a model's, a model's over its endpoint's. Auto
stores nothing. Each endpoint model, and a local model once it serves, is tested once with a tool-calling request. A
model that fails runs Lean, and its card shows the verdict under "Tool calling" with a button to test again.

## Is model routing enforced, or a polite ask?

The model a conversation runs on is real: it is the provider and model the session starts on, not an instruction. It
is a default, though, and a model chosen for the turn wins.

- A role is a job too (`role-<id>`), on a level or on none. On a level, picking the role moves the composer's model pill to
  that level's first model that can answer. The pill is what runs. On none, the ordinary state, a chat keeps the model it
  is on (Jobs lists those under **Roles on the chat's model**). The level is chosen on the role's **Runs on** tab or on
  Agent ▸ **Jobs**: one placement, in `roleSetups`. A role has no list of models of its own: a `models` list found in
  `roles.json` is moved onto a level as the sandbox starts, one named after the role when none holds just those.
- A turn that names no model (a Fix, a chore, another job the sandbox starts) is filled from its role's level, then its
  job's, stepping over a model whose account is spent or failing. An automation that starts a new agent is a job of its
  own (`automation-<id>`, listed on Jobs) and always runs on that job's level, whatever level the role it wears is on.
- Each job's models are set on Agent ▸ **Jobs**, under **Model levels**: each level is a named, ordered list of
  models (`modelSetups`) that any number of jobs and roles share. **Low**, **Medium** and **High** are always there, worked out
  from the connected accounts until someone edits one. Until a job is placed, it runs on its suggested level. Once
  placed, the assignments (`roleSetups`, keyed by job) stay as written. Suggested Low and Medium spend free sign-ins
  (Devin, Google) before subscriptions. Suggested High leads with Claude and Codex. An entry picked by its line
  (**Opus**, **Latest: Opus 5.6**, stored as `latest`) moves to each new version by itself, and one picked under
  **Exact versions** stays on it. **Use suggested models** on an edited level puts it back on the suggested list. A job on a level is also one its extension may
  start unasked (an Inbox finding's fix or review, `editor.md`); under **Not assigned** it waits for a press. An entry may name the account that pays
  (`account`), or **Any account**, which weighs remaining allowance and reset times. For Google, it tries free accounts
  that can run the selected model before paid accounts. An entry whose account is spent, failing or gone is stepped over.
  The sandbox's jobs are helpers (**Commit messages**, **Conversation titles**, **Safety judge**,
  **Loop verdicts**, **Hand-off summaries**, **Spoken replies**, **Left-open work**, **New chat routing**, **Subagent
  sizing**, **Images**) and runs (**Fixes**, **Approvals queue**, **Extension update reviews**, **Loop iterations**).
  Extensions add theirs (`contributes.modelRoles`: **Pipeline fixes**, **Deployment fixes**,
  **Issues, PRs and security alerts**, **Documentation runs**, **Acceptance runs**). A helper with no models does not run. A run with none
  opens on a connected provider. **Images** keeps only models that can draw (`make_image`): a signed-in provider that
  draws, or an image model on a connection (OpenRouter, any OpenAI-compatible server), used only while the level has it
  because each picture is paid for. Records ▸ Usage shows **Cost by job**.
- **Speech** is no job. Dictation and spoken replies run on models of this sandbox, downloaded on first use and listed
  (and deleted) under Sandbox ▸ Models ▸ **Local models** ▸ **Memory and downloads** (Advanced). A connection's speech or transcription model, or
  ElevenLabs, Cartesia or Deepgram with a stored key, is chosen in Agent ▸ Tools ▸ **Speech providers**. This sandbox
  does it instead when that fails, or when the privacy shield would mask what is sent. Listening for names never leaves it.
  **Spoken replies** is the job that writes the short text to be spoken.
- A **decision model** answers a question by picking one of the answers it is given, with how sure it is, and writes
  nothing, so no chat and no run can use one. Sandbox ▸ Models ▸ **Local models** offers one model for **Chats and
  coding** and one for **Quick decisions** (d1 2B) that this machine has room for, run on its processor side by side.
  **Add model** (Advanced) has the others, d3 nano among them. **New chat routing**, **Subagent sizing** and **Loop
  verdicts** ask it first, wherever they are placed, and their chips say so ("d1 2B first"). An answer it is unsure of
  goes to the next model on the level. On **Loop verdicts** it can only send a loop on, never end it. It never picks an
  account, and **Safety judge** never asks one. A decision model an endpoint serves (Ollama, LM Studio, OpenRouter) is
  added to a level by hand.
- What is connected at all is Sandbox ▸ Models: every account, subscription, local model and endpoint, and what needs a
  person (sign in again, verify, an admin's seat). Connecting is the owner's: send them there. A static key (Cursor,
  Devin, Z.ai, Meta, an endpoint) and a connector card can be kept in the **connections hub** on the owner's computer
  (its Passwords keyring) and taken into their other sandboxes. A subscription that renews its sign-in (Claude, Codex,
  Grok, Kimi, Gemini) is signed in on each sandbox.

"An orchestrator on one model delegating to cheaper subagents": the orchestrator runs on its conversation's model. A
spawned subagent's provider and model are named by the parent on each spawn, else the parent's own. No setting picks
them, so "spawn the cheap work on model X" in `AGENTS.md` is followed, not enforced. What is enforced:

- **After outside content.** Once the parent's turn has taken in outside content (a web chat, a fetched page, another
  conversation's message), the guardrails' `agents.spawnAfterOutside` decides per provider (Comfort allows, Secure
  asks). Asked, the start raises **Start a subagent on <provider>?**, where the owner can re-point it to another model.
  The same page decides outward actions (`outward.actions`, per `<provider>.<type>`) and whether a session a stranger
  starts may run (`outside.strangers`).
- **Fixed bounds**: 20 subagents at once per conversation (a spawn past it waits, pending, for a sibling to end), 200 in
  all per conversation (past it, refused), nesting 3 deep. They also bound an engine's in-process subagents (Claude
  Code's Agent tool), which the spawn guardrail does not cover.
- **Allowance and memory.** A spawn starts only where an account can carry it, leaving 10 points in 100 of each window
  for the owner's own chats: for about 45 minutes with all that runs there, where the window reopens within six hours (a
  subagent it cuts off goes on by itself at the reset), else to the subagent's end. And only once the sandbox has memory for it (counting the computer under it down to its
  1.5 GiB floor). Until then it waits, pending, with its place in line, and work people send goes first. It waits up to
  six hours, then ends unstarted and its parent is woken. One refused for a spent limit waits up to six hours for
  the reset (90 minutes when spawned with fallbacks, then moves to them). `agents show <id>` says where a pending one
  stands.
- **The brief.** A subagent's spawn prompt opens every turn the sandbox starts on it until a model has read it. The
  sandbox opens that brief with its own note (**You are a subagent**): which `AGENTS.md` files it already has and which
  repositories' own it must read, not to commit and where its work lands, its artifacts folder
  (`.intentic/records/artifacts/subagents/<id>/`), its siblings with their status and changed files, the build and test
  tools installed (`quiet`, `base run`, the test digest), and a four-part report. So a parent writes only the task.
- **Order.** `after: [ids]` on a spawn (`agents spawn --after <id>,<id>`) files the child pending until each named
  sibling has finished and its work is in the parent's checkout. One held on its branch waits for the parent's
  `merge`, one that failed waits for the parent. A message to it starts it at once.
- **Stop.** `stop` (`agents stop <id>`) stops a subagent and everything below it, asked by any agent above it. `all`
  stops all of the caller's; a background command's ID or a fan-out's run id stops that. A stopped subagent stays so,
  with its jobs and watches, until a person or an agent messages it. Its work stays on its branch. A person's
  **Stop all** on a card does the same.
- **Words.** `send` (`agents send`) reaches a subagent of the caller's, another conversation of this sandbox by its
  handle, or a contact.
- A subagent placed on a runner whose copy cannot be prepared runs here instead, and its parent is told.
- A **fan-out** (`mcp__subagents__fanout`; `wait` and `stop` take its run id) is a script the agent writes to
  run many subagents: each `agent()` call names its provider and model or takes the run's, under the same rules. The
  older tool names still work. Finished calls are kept, so a restart or a resumed edited script does not pay
  again. A **chain of steps** designed in the Workflows extension is something else (`automations-and-extensions.md`).
- An access without the **Subagents** shelf can do neither: the in-process agent tools are removed too.

Which model actually ran each turn: `mcp__diagnostics__turns`.
