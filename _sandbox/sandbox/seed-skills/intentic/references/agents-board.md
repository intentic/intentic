# Naming agents and telling them apart

## Where a title comes from

A conversation's title has a source, and a higher one replaces a lower one. An automatic title that is only a bare
label (a project name, a filename) can be replaced whatever its rank:

1. `derived`: the first message cut to a line (openers like "can you please" and code blocks dropped, at most 80
   characters).
2. `model`: when the **Conversation titles** job has a model (Agent ▸ Jobs), it names the conversation a moment into
   its first turn after the work and its specific problem ("Fix flaky boot timing test"). With no model the title
   stays the cut of the first message. A spawned subagent keeps a useful name its parent chose.
3. `plan`: the agent's own plan heading.
4. `user`: a rename by a person, which nothing automatic overrides.

To rename (at most 80 characters): the card's menu on the board (right-click or ⋯) ▸ **Rename**. In the chat,
double-click the title or press **F2**, or the chat list row's menu. On a review page, use its session menu. All go
through `agents.rename` (`POST /agents/{id}/rename`).

## What tells cards apart at a glance

Each card shows a leading tile tinted and marked by the kind of work read from the title (or the provider's logo), the
title, a status pill, a line naming the owner (when not you), the model, the machine when elsewhere, the branch
(without `agent/`), the lines added and removed (press them for the review) and the account, and a closing row with
reactions and the time. Cost joins that row only with **Geek metrics** on (Settings ▸ Appearance). Spend across agents
is Records ▸ Usage. The card shows neither the role nor the repository.

**Reactions** are the one mark people add: 👍 and 👎 in one press, the rest from **Add reaction**. Everyone sees them
and who left each. Up to 24 different emoji on a conversation. The board cannot filter by them.

A chat tab's right-click menu offers what the board card does (**Review changes**, **Apply now**, a fresh session,
**Archive**) beside its closes. A tab is this browser's state. There is no pin.

## There are no tags

Agents have no tags, labels, colors or stars, and roles have no icon or color. What exists instead:

- **Rename** with a convention (a project or ticket prefix): the board's search matches titles.
- The board's filters: **Everyone** / **Mine** / one chip per person, the project chip, and **Search all
  sessions…**, which matches titles and both sides' messages, archived agents included. A space before or after a word
  asks for the whole word; several words also match when a message holds them all apart, listed last. No filter by status, provider,
  model, role or reaction. The lanes are fixed: **Attention**, **Active**, **Finished**.
- The board covers this sandbox. **Home** shows which of the owner's other sandboxes have agents that need them.
- The chat list holds every open chat in the same lanes, not grouped by role: a role is shown and changed on the
  composer's **Acts as** pill.

## Where finished agents go

A finished agent is archived after `agentRetentionDays` (default 3, Privacy & safety ▸ Keeping ▸ **Finished agents**,
0 for never), or by hand from its card. The **Finished** lane's **Open the archive (N)** lists them with **Restore**.
Archiving commits what the conversation still had in progress onto its branch and frees its working copy. An idle
agent's working copy is committed and freed the same way after `heldCheckoutDays` (default 7, Keeping's Advanced side,
**Idle agents' files**), and sooner while more than 25 working copies stand: the ones idle longest go first, none idle
under six hours. A card still **Stopping** can be archived too and is filed away once the stop finishes.

A subagent rides in the tray under its parent's card. When it stops (an error, a spent limit, a Stop) its parent
is told, so the parent's card is in **Attention** only until the parent moved past it. What only a person can answer (a
permission, a plan, a setup, a credential) and a question nobody answered still reach **Attention**. Archiving a parent
takes the subagents that stopped before it last moved with it.

A subagent's finished work goes into its parent's working copy, and the owner applies the parent once, for all of it. Work
its parent has not taken yet stays in the tray as a row reading **Ready to apply**, never as a card of its own in
**Finished**; its right-click **Apply now** puts it into the parent's work. When the parent's working copy was already
freed, the work goes to the nearest agent above that still has one. Subagents of an agent on a connected computer apply
in the workspace themselves, so each of those keeps its own card with **Apply now**.

A parent whose turn ended stays in **Active** while a subagent of its still works, since that report starts its next
turn; what it asked as it closed brings it to **Attention** only once nothing it started is still running. Where
finished work applies by itself, what its subagents brought applies with that turn, so its card offers no **Accept**
meanwhile: hovering the line count says so, and the card's ⋯ menu still applies it at once. Once nothing it started is at
work and no turn is on its way, that work applies by itself. Where applying waits for a press, **Apply now** is on the card
throughout. A subagent's work going in never shows as the parent applying.

A finished turn's closing words are read for what they ask. A question, or a step only a person can do, puts the card in
**Attention** with those words on it. What the agent left or offered and nobody waits for keeps the card in **Finished**
with a count in its corner. The line over the chat's composer goes through the questions one at a time: **Yes**, **No**
or **You decide**, or the owner's own words typed into the composer. Once each has its answer, **Send N answers** sends
them all as one message, and says there what the agent **Could also do**. **Done** on a step nothing follows from, **No** to
an offer and **Skip** send nothing and start no turn: the thing comes off the card at the press, and the agent's next turn
is told. Where the agent waits for the step, the press reads **Done, go on**. Offers with no question beside them show the
first, with **Skip all** and **Do all**. The count at the line's end (**1/3**, **+2**) opens **Needs you**, everything
this chat waits on its reader for in one list: the cards, what the last reply asked, and a card of another chat that reply
asked them to answer, which is answered right there. There a question can be answered in any order or changed, and **Do
it** or **Skip** picked on one offer; an offer left alone stays listed. The key beside a field, on a question card too,
gives the answer as a secret: the value is stored under a name read off the question, asks before each use until its hosts
are set, and the agent gets only its reference. Words typed into
the composer meanwhile go after the answers as a note. What the agent says it will do next by itself is never listed,
and while its subagents work only its questions are. A thing asked about is one question, never an offer beside it, and
one answered or skipped comes back only where a later reply asks it again. While the chat's account is out of limit
a press books the message for the reset and says when (**Do at 14:10**). Where nothing can send, the press reads **Add to
message** and goes into the message box. "Land it" and "push it" are neither: the card offers both itself.

Under every message booked for later stand **Change** and **Send now**, which sends that one ahead of its time and leaves
the others on theirs; the agent's card has the same press. It goes into a running turn that takes words. Beside one that
takes none, or that waits for an answer, it reads **Send next** and the message goes after. **Send now** is the filled
button once nothing is waited for any more: the chat was moved to an account with room, or the reset came early.

## Automations that start an agent on every run

Each run of an automation that starts a new agent is a conversation of its own, but its runs share one card: the
latest run's, with a line naming the automation (**Schedule · x-follow**, **Watch · …**, **Webhook · …**) and
**Earlier runs: N**, the earlier runs being rows in its tray behind **N finished**, each opening its own chat. The card
stands where its latest run stands: an earlier failure is history once a later run ran, while a run needing something
only a person can give still pulls it into **Attention**, and a run that left work to land keeps a card of its own
until it lands. Archiving the card archives every run in it, after a dialog naming the count.
