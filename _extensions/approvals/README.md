# approvals

The Approvals rail view: the queue of everything the agent prepared but may not do unasked, from posts and actions to held automation wakes and workspace hooks, with a badge on its tile for every decision it is owed.

```mermaid
flowchart LR
    agent["Agent<br/>writes one JSON per item"] --> dir[".intentic/config/approvals/"]
    dir --> view(["approvals"])
    held["Held automation wakes"] --> view
    hooks["Unapproved hook sets"] --> view
    view -->|"badge"| tile(["Approvals tile<br/>on the rail"])
    view -->|"approve · retry · let run<br/>edit · schedule · reject"| daemon["Daemon executor"]
    daemon --> out["Post published<br/>or action turn"]
```

- Runs in the browser, compiled into the web bundle. The daemon owns the rest: [approvals-executor.ts](../../_sandbox/sandbox/src/approvals/approvals-executor.ts) fires each approved item at its due time, handing a post to the extension whose card publishes on its platform (the Discord bot's, `channel.publish`), an action that names a `performer` (e-urzad's office acts) to that extension's backend, and every other post or action to a fresh agent turn. The character limit it counts a post against is the one the platform's card declares (`channel.messageLimit`), the number its gateway spills a reply at; against a daemon from before extension API 2.54.0, whose cards declare none, it counts by the frozen table that daemon used ([message-limits.ts](../../_shared/sandbox-contract/src/policy/message-limits.ts)).
- Held automation wakes show their service authority (Runs as) beside their role posture.
- An item moves proposed → approved → running → done or failed. Approving starts a 10-second hold with a live countdown, a Stop to call it back and a Start now to skip the wait; rejecting deletes the file.
- (2026-11-28) An action whose filer asked for a passkey (`cosign: "offered"` or `"required"`, only on one naming a `performer`) shows Approve with passkey beside Approve, or in its place when required, retry included ([src/passkeyApprove.ts](src/passkeyApprove.ts)). The browser's passkey signs a challenge that is the digest of exactly what will be done (`POST /approvals/{id}/passkey`), the daemon checks the answer against the person's own passkey and keeps its signature with the yes, and the extension carrying the item out is handed it (`ApprovedAction.cosign`). Approve all skips an item that requires one.
- Posts are editable in place before approval, with a length count against the platform's limit. Platform names and logos come from the enabled extensions' catalogs.
- The tile badges every decision it is owed ([src/owed.ts](src/owed.ts)): a proposal to approve, a failure to retry, a hook set to let run or keep off, and a record that could not be read, in danger's tone while anything already broke. That badge is what brings the tile onto the rail by itself. Held wakes are listed on this page but not counted: the board draws each as a card and the Agents tile counts it. A background poll keeps the badge current while the view is closed, since hook sets live outside `/work` and no file write announces them. From 2026-09-30 to 2026-10-12 each decision was an ask in the host's Needs you inbox instead, and this tile badged nothing; the inbox left the editor, since every other tile already badged its own wait.
- A hook set lists each hook with the file declaring it, and each plugin in it with what brought it. A plugin's hooks module runs inside Claude Code, so its card says in plain words what it does, read off the events it hooks and the methods it calls, which the daemon has Claude Code's own `plugin validate` report ([src/hookSet.ts](src/hookSet.ts)); one that could not be read says so. The raw lists sit under the sentence.
- Approving, retrying, editing, scheduling, rejecting, calling back a hold and the history all happen on this page.
- Below the maintainer role the queue is read-only, and asks nothing of that reader.
- What an agent asks while it works (a permission, a question, a plan) is not this queue's; it waits on the agent's card on the board, and the empty page links there rather than reading as if nothing waited anywhere.

## Key files

- [src/extension.ts](src/extension.ts) — registers the rail view, the `approvalsAttention` poll and the badge read off it.
- [src/owed.ts](src/owed.ts) — what the queue owes a person, as the tile's badge.
- [src/ApprovalsView.vue](src/ApprovalsView.vue) — the queue: sections by what is owed, countdown strip, bulk approve.
- [src/useApprovals.ts](src/useApprovals.ts) — the queue query, upsert-by-id and reject.
- [src/useHeldWakes.ts](src/useHeldWakes.ts) — automation wakes parked for approval.
- [src/writes/usePostEdit.ts](src/writes/usePostEdit.ts) — in-place post editing, saved as typed; leaving the page sends what waits.
- [src/writes/bulkRun.ts](src/writes/bulkRun.ts) — Approve all and Hold back all, one run that goes on after the page closes.

## Commands

```sh
pnpm --filter @intentic/ext-approvals test
```
