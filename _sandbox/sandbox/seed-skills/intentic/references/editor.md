# The editor, in the owner's words

The app is **https://app.intentic.dev**, from any browser or phone (Add to Home Screen installs it). Its first screen
is **Home** (`/home`): every sandbox the person has, at once. Going into a sandbox lands on its **Agents** board.

- **Chat** (`/chat`): one conversation, docked beside the other views on a desktop and opened full screen at `/chat`;
  on a phone a conversation is its own screen under its card (`/agents/<id>`). Question cards (`AskUserQuestion`),
  plan approval, capability asks and payment approvals render here. Each session card shows a badge for what its last
  turn showed of its own work.
- **Pages in chat**: `mcp__ui__show_page` draws a self-contained HTML page inline (a chart, a table, a mock-up), in the
  chat's own theme; `mcp__ui__ask_page` draws one as a card and waits for what the page sends back with
  `window.intentic.submit(value)`. Pages run sealed: scripts yes, network no. Files they name on disk and libraries on
  the usual CDNs (jsDelivr, unpkg, cdnjs, d3js.org, cdn.plot.ly, the Tailwind CDN, jQuery's, Google Fonts) are carried
  in when the page is shown; anything else does not load. `check: true` lays the page out headless first, in a frame
  like the chat's, and returns a picture and its console. What a page's scripts throw in your chat is told to the agent
  while the turn that showed it runs; after that, the page's caption offers **Ask to fix**, which fills the composer. A
  page's button can put words in the composer (`window.intentic.send`), never send them. Each page is a file under
  `.intentic/records/artifacts/pages/<conversation>/`; its caption opens it full size or shares it in the one Share dialog every file, folder, conversation and app uses: **Live** copies it into `public/` (served only while this sandbox runs), a **Snapshot** is a link that opens while it is off (`share-links create` from a turn). Everything shared is listed on Sandbox ▸ Shared. A
  connected MCP server's own app (an MCP Apps `ui://` resource) is drawn the same way after a call to its tool. The
  owner can switch all of it off (Sandbox ▸ Agent ▸ Tools ▸ **Pages in chat**).
- **`/` commands**: a `/` at the start of the composer lists the chat's commands. The editor answers its own, on every
  provider and without a turn or a new session: `/help`, `/usage` (`/cost`, `/stats`), `/context`, `/status`,
  `/todos`, `/model [name]`, `/effort [level]`, `/plan [task]`, `/clear` (`/new`, `/reset`: a new chat), `/rename`,
  `/copy`, `/stop`, `/config` (`/settings`). Their answer is a card over the composer or the control they name. Beside
  them come the agent's own commands and skills (`/compact`, `/code-review`, a workspace skill as `/<its name>`), which
  run as a message. A skill somebody wrote keeps its name over the editor's, as in Claude Code; anything else that
  starts with `/` (`/ext/deployments looks off`) is an ordinary message.
- **Code review in chat**: a harness's own reviewer draws its findings as one card in the chat: Claude Code's
  `/code-review [low|medium|high|xhigh|max]`, Codex's `/review [branch <name> | commit <sha> | what to look at]`. Each
  finding opens its file at the line, and **Fix** (one, or all) writes the ask into the composer. OpenCode's `/review`
  answers in prose. Typed in an agent's own chat, the review reads that chat too, so it is the agent checking itself.
- **Fresh sessions on an agent's work**: an agent's card menu (**Fresh session on this work** ▸ Code review, Test, Own
  ask) and its page's session menu open a new chat on that agent's work as it is now, with none of its conversation, so
  a review or a test judges the result rather than the reasoning (the way Claude Code's and Codex's own reviewers run).
  None of them is required. A strip over the composer names the work and switches what the chat is for; the ask stays
  editable until you send it. The new chat hangs under the agent's card with a kind tag, and its edits go back into that
  agent's work. Its findings never reach the agent by themselves: in the review card, **Fix in the original** puts them
  in the agent's own composer, where you press Send. A card's corner carries one stamp per check that ran on its work:
  its own last check (**Self-check**: passed after last edit, or last run failed), then the latest of each kind run on
  it (**Code review**: 3 findings open, **Test**: done), marked "work changed since" with **Again** once the work moved
  past it. Pointing at the stamps says each in words. A check that never ran says nothing, and none of them is a gate.
- **Agents** (`/agents`): the fleet board, every conversation as an agent with its branch and status. Every agent a
  conversation started hangs under its card as a row, whichever way it was started, and the chat's list of open chats
  hangs the same rows under its cards: a conversation it spawned (its row opens its own chat) and a subagent its runtime
  ran in-process (its row shows that subagent's own transcript in the parent's chat). Either way the chat is read-only:
  a bar stands where the message box would, naming the parent and leading back to it, since the parent directs its
  subagents; a spawned one can still be written to directly from the bar. A spawned child's code goes back into its
  parent's checkout, as an in-process subagent's edits do, so the family lands once, with the parent. **Land** (in plain
  words, **Accept**) applies a conversation's delta to the main tree; a conflict card names the paths. Cards carry
  titles, reactions and a tint for the kind of work, never tags (`agents-board.md`). With geek metrics on (Settings ▸
  Appearance), the right of the board's header carries the sandbox's CPU, memory and disk as three small meters, beside
  the night moon and **New agent** (the search sits in the middle). Once anything nears a limit
  the meters give way to one line naming the resource worst off ("Memory 13 / 17 GiB · swap full", "+1" for any other).
  A press opens a panel with every figure, memory by kind of process, and memory and CPU by session; each card shows its
  own conversation's. Desktop only: a phone shows no geek metrics.
- **Status bar** (the foot of the desktop window): what the sandbox is running, not places. The terminal's toggle
  (Ctrl+`, developers only), then chips that are there only while live: **Browsers**, one chip for the app previews open, the
  agents' open browsers and the sandbox's desktop while a window is open (amber while an agent
  waits on you in one); a port open to the internet (amber); a connected VPN. Each chip opens its page. Nothing running
  means no chip: the palette still reaches Browsers, an app's preview and the desktop.
- **Inbox** (`/ext/inbox`, a rail tile once any source has something, counting what waits on the owner): every problem
  found in the work as one list, the owner's move first, then what an agent is on, then what waits on others: the
  owner's users' bug reports and other sandboxes' (the issues extension), the repositories' open issues and pull
  requests, failing CI, what PostHog measured. A rail picks one source; each row has the agent on it and **Fix with
  agent** (or Review, or Investigate), and opens its source's own board on it, where every other press is: Issues & PRs,
  Product health, Issues, or a failed run's graph beside it. Those boards have no rail tile of their own; the Inbox's top
  has a glyph for each. Asks (a post, a payment, anything waiting for a yes) are not findings and are not listed there.
  An agent reads the same findings through the `inbox` server (`findings`, `brief`).
- **Asks** (`/ext/asks`, the rail tile that took the Approvals tile's place): everything waiting on a person's answer,
  across conversations, as one list answered in place: open needs (a connection, a secret, a tool, a queued call),
  turns parked in their chats on a plan, a question or a permission, held automation wakes, people asking for access,
  workspace extensions waiting for their yes, and posts, actions and hook sets an agent prepared (the approvals
  extension's). Filters by kind (Questions & plans, Connections & secrets, Posts & actions, Queued calls, People &
  access, Sandbox changes); what an agent is stopped on leads. A plan or question opens its chat beside the page. Its
  tile counts only what no other tile counts (a conversation's waits stay counted on Agents). Its top opens the **Posts
  & actions** board (edit, schedule, history of what was approved) and the standing answers (Guardrails exceptions,
  Access ▸ Allowed). Findings are the Inbox's, never listed here.
- **Pipelines** (`/ext/pipelines`, opened from the Inbox once a GitHub or GitLab account is connected): the workspace
  repositories' CI runs, each run's jobs drawn as a graph, with rerun, cancel and Fix. A failing main-line branch shows above the runs with the one fix agent on it and what was last decided
  about it: the agent has it, it waits for you, or it is only reported because **Repair main when its CI fails**
  (Sandbox ▸ Agent ▸ Finishing) is off. Nothing checks a push on its way out: what a push broke is CI's to say, and on
  main the fix agent takes it (`checks-and-ci.md`).
- **Connections** (`/connections`, called Capabilities until 2026-12-19; `/capabilities` still opens it): what the
  sandbox is connected to, each a connector, account, computer, server or service. Its rail lists **Connected**, then
  **Devices** (`/devices`: the machines this sandbox reaches, a filter of the same page), then **Add a connection**
  with every kind there is to add, by category. One **Simple | Advanced** switch beside its title: Simple leaves out
  **Custom** (an MCP server, model endpoint or local model of your own) and the background processes on a card, and
  Advanced opens each form's advanced fields; a link to the Custom category opens Advanced by itself, and a tile's own
  link opens it at either level. Extensions and Claude plugins installed from git are on Sandbox ▸
  Extensions (**From git**), not here. The account's recently deleted sandboxes are a page of
  the account's (`/deleted-sandboxes`), linked at the foot of the sandbox switcher and Home while one can come back.
- **Sandbox** (`/sandbox/<tab>`): Overview (the sandbox's three answers: **How it runs**, hands-off or hands-on;
  **Guardrails**, Comfort or Secure; **Connections**, what it reaches; then its version, update and Sandbox URL), Usage,
  Models (every account, subscription, local model and endpoint it can run on), Agent (`?section=` jobs, instructions,
  tools, finishing), Environment,
  Secrets, Extensions (finding and installing them too), Access (`?section=` people, bots, shared, sign-in, programs,
  allowed), Roles, Map (who gets in and everything the sandbox reaches, on one drawing), Privacy & safety (tabs: Data
  protection, Privacy shield, Guardrails, Retention), and Activity (`?section=audit` for the audit log).
  Overview, Agent and Guardrails each have one **Simple | Advanced** switch beside the page's title. Simple is what the
  three answers decide: Overview's three answers and any problem, Agent's **From your answers** (finished work, when a
  turn breaks, an agent's questions, night hours, each linking to the answer that decides it), Guardrails' posture and
  its **Exceptions**. Everything else on those pages is Advanced, which a link to a card or a category opens by itself.
- **Workspace** (`/workspace/<path>`): the file tree, and the Changes panel where work is committed (**Commit**, or
  **Save N changes** in plain words). **Apps** (`/ext/run`, a rail tile once
  a repository exists): every app the repositories declare, one lane for the sandbox and one per computer, each with
  Run, Stop and its preview. **Browsers** (`/browsers`): the agents' browser windows and the sandbox's desktop as tabs,
  and an app's preview once opened. **Settings** (`/settings`): the owner's own preferences, not
  the sandbox's, except Appearance ▸ **How you work**, git's words (**I write code**) or plain ones (**I don't**), which
  the sandbox keeps per person so all of their devices read the same words.

## Who changes what

Settings and config are the owner's to change from the editor (Sandbox ▸ Models, ▸ Agent, ▸ Secrets, ▸ Roles, ▸
Extensions, ▸ Environment, and the tabs of Privacy & safety: Data protection, Privacy shield, Guardrails, Retention).
Read them to answer questions; edit them only when asked to. What happened is Sandbox ▸ Activity, in tabs: turns,
commands the judge checked, what the shield masked, and the audit log of what people did.
