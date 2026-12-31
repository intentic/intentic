# approvals

The Posts & actions board: everything the agent prepared but may not do unasked, from posts and actions to held automation wakes and workspace hooks, edited, scheduled and looked back on here. Each decision it is owed is also a card in Attention on the editor's Agents board, answered there beside every other wait.

Runs in the browser. The agent writes one JSON file per item into `.intentic/config/approvals/`, and the daemon's [executor](../../_sandbox/sandbox/src/approvals/approvals-executor.ts) carries out each approved one when due.

## The board

Three sections answer a reader's three questions. **Waiting on you** is a card per decision: its title says what a yes does, then what to read, then the answer at the foot. **On its way** and **Done** are a line each that opens to the whole item, its report and its run.

## Rules

- An item goes proposed, approved, running, then done, failed or blocked. Approving starts a 10-second hold with Hold back and Start now. Rejecting deletes the file.
- Blocked means only a person can clear it (login, passcode, captcha). Nothing went out. Items sharing that login wait behind it, so one wall is one ask.
- A yes covers the item as shown. The daemon refuses one that changed afterwards, since agents can write the queue.
- A post past its platform's limit cannot be approved where the card says how the platform counts (X). The daemon refuses it, by the account it goes out as; elsewhere the count only warns.
- A failure is one or two sentences (`error`). What an agent needs to put it right is `report`, folded on the card with the earlier tries and the plan. An `error` as long as a report is folded too.
- A failed action lights **Fix with agent**, not Retry: carried out again unchanged, it stops at the same cause. While that agent works, the item is under On its way and asks nothing. Once its fix is in, Retry is lit.
- Below the maintainer role the queue is read-only and asks nothing of the reader.
- Each item names the chat it came from. The daemon reads that from the workspace's history, never from the item, which an agent writes.
- Held wakes are listed here but not sent as asks, because the editor already lists them.
- Hook sets live outside `/work`, so a background poll keeps asks current while the view is closed.
- Questions and permission cards from a running agent are not this board's; they are on that agent's card.

## Key files

- [src/extension.ts](src/extension.ts): registers the view, the poll and the asks.
- [src/owed/asks.ts](src/owed/asks.ts): one ask per owed decision.
- [src/ApprovalsView.vue](src/ApprovalsView.vue): the board.
- [src/board/queue.ts](src/board/queue.ts): which section an item is in, and its order there.
- [src/failure/failure.ts](src/failure/failure.ts): what a failure says at a glance, and which step it lights.
- [src/cards/AskCard.vue](src/cards/AskCard.vue): the card every decision is drawn on.
- [src/useApprovals.ts](src/useApprovals.ts): the queue query and reject.
- [src/passkeyApprove.ts](src/passkeyApprove.ts): Approve with passkey.
- [src/writes/bulkRun.ts](src/writes/bulkRun.ts): Approve all, Hold back all and Continue.

## Commands

```sh
pnpm --filter @intentic/ext-approvals test
```
