# host-agents

Coding agents run on the user's own computer, outside every sandbox: each harness is driven over the Agent Client Protocol and served to the editor's chat as the sandbox contract's own turns.

```mermaid
flowchart LR
    chat["Editor's chat<br/>in a desktop window"] -->|"agent.run · attach · reply · stop<br/>agents · providers · accounts"| host(["host-agents<br/>inside intentic-files"])
    host -->|"ACP on stdio"| harness["The reader's harness<br/>Claude Code · Codex · Gemini CLI · …"]
    host -->|"wsl.exe -d distro"| distro["The same, inside<br/>the folder's WSL distro"]
    host --> record["~/.intentic/host-agents<br/>one file per conversation"]
    host --> engines["~/.intentic/engines/host-agents<br/>harnesses fetched once,<br/>and the Bun that fetches them"]
    reading["acp-events<br/>the daemon's own reading"] --> host
    harness -->|"MCP on loopback<br/>a bearer per conversation"| host
    host -->|"ask: open, run a script, …"| browser["Intentic Browser<br/>in the desktop app"]
    host -->|"dials, serves the same tools"| sandbox["A sandbox let into<br/>this browser"]
```

- **What it is for.** A reader whose sandbox is broken, whose machine cannot run one, or who wants their own harness
  with a chat on it, starts a conversation on this computer from a desktop window. It runs inside the app's file
  server ([local-files](../local-files)), which serves it beside each window's folder; nothing here listens by itself.
- **The chat is the sandbox's own.** Every procedure is answered in the sandbox contract's shapes (`procedures/`):
  `agent` (run, attach, reply, stop), `agents` (the cards, the transcript, the archive), `providers` and `accounts`. A turn's frames
  are folded by the contract's own `TranscriptFold`, read from the agent by [acp-events](../../_sandbox/acp-events), and
  each row is stamped with its run and its id by the contract's `RunRowIds`, as the daemon's are. So the editor draws a
  turn here with the components that draw one in a sandbox, and nothing in the wire is special to this side.
- **What is deliberately absent.** No private copy of the folder and no landing: an agent edits the reader's own files
  as they are. No fence: it runs as the reader. No subagents, automations, loops or schedules, no credential of
  Intentic's, nothing reachable from another machine, and nothing that calls the platform, so it works while Intentic's
  own servers are what is down. Work that should be contained, unattended or shared belongs in a sandbox.
- **On from the start.** A window whose folder this process serves may start a turn at once: there is nothing to
  turn on first. _(2026-12-08) Until then no turn started, nothing was fetched and nothing was signed in until the
  reader had pressed "Turn on agents for this computer" on a screen saying what an agent outside a sandbox can reach,
  and the app passed that yes on (`accepted()`). The owner judged the extra step a place a new reader turned back. The
  chat's own "This computer · no sandbox" badge still says, every time, that nothing contains the agent, and the
  posture below did not change._
- **It asks until the reader says otherwise, once.** In a sandbox a container is the boundary and a turn runs without
  asking; here a conversation starts in the agent's own asking mode, and every call it asks about goes to the reader on a
  permission card (`posture.ts`, `asks.ts`). A yes to everything is a mark on the conversation (`autoApprove`), not on one
  turn: it is put on by "Allow all" on a card about one of its calls, by the composer's Auto, or from the board, holds
  for every later message, and can be taken back while a turn runs. From then on the agent is put in its own run-without-asking mode;
  where it has none or refuses it (Claude Code withholds its own from root), in the one that asks least, and what it still
  asks is answered yes. The card already waiting, and any other beside it, goes ahead at once. A plan and the agent's own
  questions always reach the reader. A harness's own allow rules still apply, as they do in the reader's terminal: one
  that allow-lists its shell asks nothing before running it.
  _(2026-12-22) Until then `bypassPermissions` was served as "accept file edits without a card" and a yes to everything
  ended with the turn it was given in, with no word of it on the card. The owner, sending an agent here to free a sandbox
  that was stuck, was asked about every command and found no way to allow them all. Asking first is still where a new
  reader starts, since nothing contains the agent; the editor remembers the last pick between the two on this computer._
- **The person's browser, by the person's leave** (2026-12-22, [`src/browser/`](src/browser),
  [browser.md](../../docs/architecture/browser.md)). Each conversation's session is told of an MCP server at this
  process, with a bearer of its own, whose tools open, read and work pages in Intentic Browser. A site is allowed on a
  card in the conversation: once, for the conversation, or for good, which the app keeps. Money, passwords and deletion
  are asked about every time. These tools ask for themselves, so a harness's own question about one is answered yes
  (`asksItself`), and a yes to everything in the conversation does not reach them: it answers the agent's own calls and
  no card of the browser's. A card outlives the call that raised it, since a harness gives up on a tool after a minute
  (Codex) or five: the agent is told to try again, and finds the answer waiting. A request that carries an `Origin` is a
  web page's and is turned away. An agent inside a WSL distro has no browser: the distro's loopback is not this
  computer's.
- **A sandbox's agents in the same browser** (2026-12-22, `sandbox-links.ts`, `sandbox-tools.ts`,
  `sandbox-consent.ts`). For each sandbox the person paired, this process keeps one connection it dialled itself and
  serves the sandbox contract's `webextContract` on it, as the extension does from Chrome: the same tools plus
  `ask_access`, `connect_site`, `lend_site` and `type_ticket` (which the agent's own list never shows), files both ways
  (`sandbox-files.ts`), user scripts (`sandbox-scripts.ts`), and whatever site kits the process around this one brings
  (`createSandboxLinks`' `tools`; [local-files](../local-files) brings ChatGPT). The app holds the tokens and
  hands them over on stdin; this process keeps them in memory and logs none. The switches the sandbox's card pushes
  (read, act, pictures, sign-ins) are held here. A question goes to the app, which asks in the browser: a chat card
  would be in the sandbox. Opening a site nobody allowed is refused, where an agent here is asked about it at once, and
  a tab the person has on such a site is never named to it. A socket closed as revoked makes the app forget the pairing.
  Every call, from a sandbox or from here, is told to the app as it ends, for the person's list of what agents did
  (`activity.ts`).
- **A plan is approved on the plan card.** Claude Code asks for leave to end planning as it asks about any call, with the
  plan in the call rather than in the ask; it is read out of either and raised as the contract's `plan`. A yes goes on in
  the conversation's own posture, and words written with it are said into the turn. A no keeps the agent planning, and
  the words are what it plans from next.
- **What is said while a turn runs is heard in it, where the agent can hear.** Claude Code's adapter takes words into a
  running turn (`_session/steering`, named in its answer to `initialize`); every other harness's wait on the card as a
  queue, where one can be taken back, and go out together as the next turn.
- **A card says what its agent is doing** (`progress.ts`): the step it is on, its checklist, and the request it waits on
  with its command, so the board can answer it without the chat being opened, as it can for an agent in a sandbox.
- **A conversation works in its window's folder, where the folder is** (`place.ts`). On this computer's own side the
  harness is started directly. For a folder inside a WSL distro (`\\wsl.localhost\<distro>\…`) it is started inside
  that distro, where the reader's tools and that side's sign-in live. Either way it is started with the environment the
  reader's own login shell has, asked once per side, so an agent finds what a terminal would (a version manager's
  PATH); a program on one of Windows' drives that a distro's PATH lists is never taken for the distro's own. A window
  sees only its own folder's conversations.
- **Harnesses** (`harnesses.ts`). Grok Build, Kimi, Devin and OpenCode speak the protocol in their own program and
  run only where the reader installed them. Claude Code and Codex speak it through an adapter their vendor publishes,
  and Gemini CLI through its own program started with `--acp`. Those three are used from PATH, or fetched once from
  npm, at a version pinned here, under the reader's home in that place and never globally (`engines.ts`), so a reader
  who has none of them installed is still offered all three. On this computer's own side a fetched one is fetched by a
  Bun of its own and run by the reader's Node, or by that Bun where there is none; inside WSL the distro's own npm and
  Node do both. The Bun is npm's package for the platform, fetched the first time a harness has to be, checked against
  an integrity pinned here and kept beside the adapters (`bun.ts`): 70 to 83 MB to download, 139 to 163 MB on disk.
  _Until 2026-12-21 this process acted as Bun itself (`BUN_BE_BUN=1`), which a program compiled ahead of time cannot: it
  carries no Bun command line. Measured that day with the compiled `intentic-files` and no Node on PATH, Bun's own
  download included: Gemini CLI set up in 7.5 s on Linux and 51 s on Windows, Claude Code in 12 s and 93 s._
  _Measured 2026-11-24: Claude Code's adapter is 822 MB on disk on Linux (fetched in 26 s), 436 MB on Windows (79 s)
  and 457 MB inside a WSL distro (15 s, by the distro's npm); Codex's is 179 MB on Windows (5 s). Measured 2026-12-08:
  Gemini CLI 0.72.1 is 123 MB on disk on Linux, fetched in 2 s by npm with install scripts skipped, so its optional
  native modules (a terminal and a keychain) were not built; not measured on Windows or by Bun._
- **Sign-in is the harness's own** (`sign-in.ts`). Nothing here holds a credential. A harness already signed in for the
  reader's terminal is signed in here. Otherwise the agent's own sign-in is run, the way it offers over the protocol:
  asked of the running agent, or as its own command with no terminal, its page's address read off what it prints. The
  browser opens on the computer the reader is at and the attempt finishes by itself (the contract's `device` flow).
  A harness that names an account and still refuses a turn (a stored login past its time limit) is treated as needing
  one: its account is listed with `needsReauth`, and the sign-in is really run again.
  Signing out is the harness's own too: the protocol's `logout`, which Claude Code's and Codex's adapters offer, clears
  the stored sign-in (the terminal's as well), so the next sign-in may be another account. A harness that offers no
  `logout` (Gemini CLI 0.72.1) is refused with words saying to sign out in a terminal.
- **Kept small on purpose** (`store.ts`). One JSON file per conversation, holding the card's facts and every settled
  row, written behind each change with only the newest write landing. A sandbox's daemon keeps a compressed record log,
  a conversations database and a run journal because many agents and many readers share it; here one reader's
  conversations are written by the one process that runs them. When the app quits under a running turn, the turn is cut
  and what it had drawn is written before the process goes (`state.ts` `interruptAll`; the app gives the file server a
  moment for it), so the conversation opens again on what the reader saw, marked interrupted, and its next turn resumes
  the harness's own session. Only a crash loses a running turn's rows: no run is journalled as it goes.
- **One harness process per side of the computer**, kept across turns and ended after a quarter of an hour idle
  (`connection.ts`). Every one of them ends with this process, which ends with the app: nothing of an agent outlives
  it.

## Key files

- [src/host-agents.ts](src/host-agents.ts) — what the file server holds: the procedures for a folder, the roster's listeners, how many turns run.
- [src/turn.ts](src/turn.ts) — one turn over a harness's connection: session, mode, model, prompt, and what reaches it while it runs.
- [src/asks.ts](src/asks.ts) — what a turn asks the reader: a call, a plan, the agent's own questions.
- [src/posture.ts](src/posture.ts) — which of an agent's own modes each of the reader's three answers means.
- [src/progress.ts](src/progress.ts) — a turn's frames as its card says them.
- [src/turns.ts](src/turns.ts) — a turn's life in its conversation: started, followed for its card, settled into the record.
- [src/place.ts](src/place.ts) — the two sides of a computer, and the login environment a harness is started with.
- [src/browser/consent.ts](src/browser/consent.ts) — what an agent may do in the person's browser, and how it is asked.
- [src/browser/tools.ts](src/browser/tools.ts) — the browser tools themselves, over the scripts of [browser](../browser).
- [src/browser/sandbox-links.ts](src/browser/sandbox-links.ts) — the sandboxes this browser is paired with: a code redeemed, a connection each, a pairing forgotten.
- [src/browser/sandbox-tools.ts](src/browser/sandbox-tools.ts) — what a sandbox's agent may call here, and its card's switches.
- [src/browser/sandbox-scripts.ts](src/browser/sandbox-scripts.ts) — the user scripts such an agent writes: tried, asked for, and what is said of them that no engine here can promise.
- [src/engines.ts](src/engines.ts) — how a harness is found in a place, and fetching its adapter.
- [src/bun.ts](src/bun.ts) — the Bun that fetches an adapter on this computer's own side, and its pins.
- [src/sign-in.ts](src/sign-in.ts) — the harness's own sign-in, run for a card that only waits.

## Commands

```sh
pnpm --filter @intentic/host-agents test         # whole turns against a harness that is a real ACP process
pnpm --filter @intentic/host-agents typecheck
```
