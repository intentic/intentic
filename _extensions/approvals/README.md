# approvals

Posts & actions: everything the agent prepared but may not do unasked, from posts and actions to workspace hooks. It has no page of its own. The editor's Agents board draws all of it, and each item opens there to this extension's own card, where it is edited, scheduled, answered and looked back on.

Runs in the browser. The agent writes one JSON file per item into `.intentic/config/approvals/`, and the daemon's [executor](../../_sandbox/sandbox/src/approvals/approvals-executor.ts) carries out each approved one when due.

## On the board

- **Attention** holds a card per decision. Opened, it is what to read, then the answer at the foot. A yes counts down there, with the way to call it back.
- **Up next** holds what was said yes to and is still to happen: running, counting down, waiting its turn, or dated.
- **Finished** ends with a folded **Posts & actions** panel: what was done, newest first, each with its report and its run, and then the hook sets kept off.

## Rules

- An item goes proposed, approved, running, then done, failed or blocked. Approving starts a 10-second hold with Hold back and Start now. Rejecting deletes the file.
- Blocked means only a person can clear it (login, passcode, captcha). Nothing went out. Items sharing that login wait behind it, so one wall is one ask.
- A yes covers the item as shown. The daemon refuses one that changed afterwards, since agents can write the queue.
- A post past its platform's limit cannot be approved where the card says how the platform counts (X). The daemon refuses it, by the account it goes out as; elsewhere the count only warns.
- A failure is one or two sentences (`error`). What an agent needs to put it right is `report`, folded on the card with the earlier tries and the plan. An `error` as long as a report is folded too.
- A failed action lights **Fix with agent**, not Retry: carried out again unchanged, it stops at the same cause. While that agent works, the item is in Up next and asks nothing. Once its fix is in, Retry is lit.
- Below the maintainer role nothing is asked of the reader, who still sees what is on its way and what was done.
- Each item names the chat it came from. The daemon reads that from the workspace's history, never from the item, which an agent writes.
- An action an agent is carrying out is that agent's own card, so it is no row here.
- Held automation wakes are the board's own cards. Only a file of one that cannot be read is named here, since no card could.
- Hook sets live outside `/work`, so a background poll keeps the board current.

## Key files

- [src/extension.ts](src/extension.ts): registers the queue with the board, and the poll behind it.
- [src/board/asks.ts](src/board/asks.ts): one ask per owed decision, and the rows of what is ahead and what was done.
- [src/board/queue.ts](src/board/queue.ts): where an item stands on the board, and in what order.
- [src/Whole.vue](src/Whole.vue): one item opened, with every press it has.
- [src/cards/](src/cards): the card each state draws, all on [CardLayout.vue](src/cards/CardLayout.vue).
- [src/failure/failure.ts](src/failure/failure.ts): what a failure says at a glance, and which step it lights.
- [src/useApprovals.ts](src/useApprovals.ts): the queue query and reject.
- [src/passkeyApprove.ts](src/passkeyApprove.ts): Approve with passkey.
- [src/writes/](src/writes): words saved as typed, Continue, and the card a yes keeps for its hold.

## Commands

```sh
pnpm --filter @intentic/ext-approvals test
```
