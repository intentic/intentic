# approvals

The Posts & actions board: everything the agent prepared but may not do unasked, from posts and actions to held automation wakes and workspace hooks, edited, scheduled and looked back on here. Each decision it is owed is also an ask on the editor's Asks page, where it is answered beside every other wait.

```mermaid
flowchart LR
    agent["Agent<br/>writes one JSON per item"] --> dir[".intentic/config/approvals/"]
    dir --> view(["approvals"])
    held["Held automation wakes"] --> view
    hooks["Unapproved hook sets"] --> view
    view -->|"api.asks"| asks(["Asks page<br/>and its tile"])
    view -->|"approve · retry · let run<br/>edit · schedule · reject"| daemon["Daemon executor"]
    daemon --> out["Post published<br/>or action turn"]
```

- Runs in the browser, compiled into the web bundle. The daemon owns the rest: [approvals-executor.ts](../../_sandbox/sandbox/src/approvals/approvals-executor.ts) fires each approved item at its due time, handing a post to the extension whose card publishes on its platform (the Discord bot's, `channel.publish`), an action that names a `performer` (e-urzad's office acts) to that extension's backend, and every other post or action to a fresh agent turn. The character limit it counts a post against is the one the platform's card declares (`channel.messageLimit`), the number its gateway spills a reply at; against a daemon from before extension API 2.54.0, whose cards declare none, it counts by the frozen table that daemon used ([message-limits.ts](../../_shared/sandbox-contract/src/policy/message-limits.ts)).
- Held automation wakes show their service authority (Runs as) beside their role posture.
- An item moves proposed → approved → running → done, failed or blocked. Approving starts a 10-second hold with a live countdown, a Stop to call it back and a Start now to skip the wait; rejecting deletes the file.
- (2026-12-22) A run stopped by something only a person can clear (a login page, a passcode, a captcha) is blocked, not failed: nothing went out, and the row and its ask say what to clear, with Continue and a link to Browsers. Posts by one role on one platform, and actions by one role, share a login, so a turn works them one batch at a time, and while one is blocked the approved ones behind it wait ([schemas/approvals.ts](../../_shared/sandbox-contract/src/schemas/approvals.ts) `waitsBehind`). What one wall stopped is one ask, and Continue is a yes to all of it. Before, four approved X messages ran as four turns in one browser and failed four times on one passcode.
- (2026-11-28) An action whose filer asked for a passkey (`cosign: "offered"` or `"required"`, only on one naming a `performer`) shows Approve with passkey beside Approve, or in its place when required, retry included ([src/passkeyApprove.ts](src/passkeyApprove.ts)). The browser's passkey signs a challenge that is the digest of exactly what will be done (`POST /approvals/{id}/passkey`), the daemon checks the answer against the person's own passkey and keeps its signature with the yes, and the extension carrying the item out is handed it (`ApprovedAction.cosign`). Approve all skips an item that requires one.
- Posts are editable in place before approval, with a length count against the platform's limit. Platform names and logos come from the enabled extensions' catalogs.
- Every decision it is owed is an ask on the editor's Asks page ([src/owed/asks.ts](src/owed/asks.ts), `api.asks`, extension API 2.82.0): a proposal to approve, a run blocked on you, a failure to retry (listed as broken), a hook set to let run or keep off, and a record that could not be read. Posts and actions are listed under Posts & actions, hook sets under Sandbox changes, each answerable there with the same writes this page makes (a passkey's yes included), and each opening this board on its slice. With Asks there, this view leaves the rail and the Asks tile counts these asks; on an older host it keeps its own tile, badged with the same decisions ([src/owed/owed.ts](src/owed/owed.ts)), in danger's tone while anything already broke. Held wakes are listed on this page but not handed over: the host lists every held wake itself. A background poll keeps the asks current while the view is closed, since hook sets live outside `/work` and no file write announces them. From 2026-09-30 to 2026-10-12 each decision was an ask in the host's Needs you inbox, beside a tile of its own; the inbox left the editor, since every other tile already badged its own wait. Since 2026-12-19 the Asks tile takes this one's place instead of sitting beside it, so each wait is counted once.
- A hook set lists each hook with the file declaring it, and each plugin in it with what brought it. A plugin's hooks module runs inside Claude Code, so its card says in plain words what it does, read off the events it hooks and the methods it calls, which the daemon has Claude Code's own `plugin validate` report ([src/hookSet.ts](src/hookSet.ts)); one that could not be read says so. The raw lists sit under the sentence.
- Editing, scheduling, rejecting, calling back a hold and the history happen only on this page; approving, retrying and answering a hook set happen here or on the Asks page.
- Below the maintainer role the queue is read-only, and asks nothing of that reader.
- What an agent asks while it works (a permission, a question, a plan) is not this board's; it waits in its chat and on the Asks page, and the empty page links there rather than reading as if nothing waited anywhere (to the Agents board on a host without Asks).

## Key files

- [src/extension.ts](src/extension.ts) — registers the view, the `approvalsAttention` poll and the asks (or, on an older host, the badge) read off it.
- [src/owed/asks.ts](src/owed/asks.ts) — what the queue owes a person, one ask per decision, with the presses that answer it.
- [src/owed/owed.ts](src/owed/owed.ts) — the same decisions as one badge, for a host without Asks.
- [src/ApprovalsView.vue](src/ApprovalsView.vue) — the queue: sections by what is owed, countdown strip, bulk approve.
- [src/rows/BlockedRows.vue](src/rows/BlockedRows.vue) — the first of those sections: what waits on the reader to clear something, one row per thing in the way.
- [src/useApprovals.ts](src/useApprovals.ts) — the queue query, upsert-by-id and reject.
- [src/useHeldWakes.ts](src/useHeldWakes.ts) — automation wakes parked for approval.
- [src/writes/usePostEdit.ts](src/writes/usePostEdit.ts) — in-place post editing, saved as typed; leaving the page sends what waits.
- [src/writes/bulkRun.ts](src/writes/bulkRun.ts) — Approve all, Hold back all and Continue, each one run that goes on after the page closes.

## Commands

```sh
pnpm --filter @intentic/ext-approvals test
```
