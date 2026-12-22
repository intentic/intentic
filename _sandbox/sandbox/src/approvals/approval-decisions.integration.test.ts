import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActionApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { QueuedNeed } from "@intentic/sandbox-contract/schemas/queued-need";
import { type ApprovalRoots, approvalStandings, gateYeses, ledgerOf, recordApproval, spendApprovals } from "./approval-decisions.js";

// Spending a yes is the claim whoever acts on it makes: it removes the yes only when the yes covers the item as it stands
// now, in one serialized change of the ledger on the history volume, so two claims cannot both win and an edited item
// cannot be claimed at all.

const item: ActionApprovalSummary = {
    id: "e-urzad-1",
    kind: "action",
    summary: "EZD RP: add 1 file(s) to case sprawa-1",
    details: "Adds the draft.",
    instructions: "Nothing for a turn to run.",
    performer: { extension: "intentic.e-urzad", digest: "a".repeat(64) },
    status: "approved",
    createdAt: 1,
};

let roots: ApprovalRoots;

beforeEach(async () => {
    roots = { historyRoot: await mkdtemp(join(tmpdir(), "spend-history-")), workspaceRoot: await mkdtemp(join(tmpdir(), "spend-work-")) };
});

afterEach(async () => {
    await rm(roots.historyRoot, { recursive: true, force: true });
    await rm(roots.workspaceRoot, { recursive: true, force: true });
});

test("a yes is spent once, with who gave it and when, however many claim it at once", async () => {
    await recordApproval(roots, item, "urzednik@example.gov.pl", 1_760_000_000_000);
    const claims = await Promise.all([spendApprovals(roots, [item]), spendApprovals(roots, [item]), spendApprovals(roots, [item])]);
    expect(claims.map((spent) => spent.size).toSorted()).toEqual([0, 0, 1]);
    expect(claims.find((spent) => spent.size === 1)?.get(item.id)).toEqual({ approver: "urzednik@example.gov.pl", approvedAt: 1_760_000_000_000 });
    expect(await (await approvalStandings(roots))(item)).toBe("unapproved");
});

test("an item changed since its yes is not spent, and its yes stays on record as changed", async () => {
    await recordApproval(roots, item, "urzednik@example.gov.pl");
    const edited = { ...item, performer: { extension: "intentic.e-urzad", digest: "b".repeat(64) } };
    expect((await spendApprovals(roots, [edited])).size).toBe(0);
    expect(await (await approvalStandings(roots))(edited)).toBe("changed");
});

test("an item nobody approved is not spent: writing approved into it is no claim", async () => {
    expect((await spendApprovals(roots, [item])).size).toBe(0);
});

// A call a gate asked about: its need is a workspace file any turn can write, so only what is pinned lets it run.
const call: QueuedNeed = {
    kind: "queued",
    key: "payment:abc",
    call: { gate: "device-command", device: "rog", program: "rm -rf ~/old-builds", how: "command" },
    useCase: "devices.commands",
    source: "outside",
    because: "this turn took in outside content",
};
const need = { id: "need-1", conversationId: "falcon", subject: call };
const CHANGED = [
    ["changed", { ...need, subject: { ...call, key: "payment:other" } }],
    ["moved to another conversation", { ...need, conversationId: "other" }],
    ["renamed", { ...need, id: "need-2" }],
] as const;

test("a yes to a call is spent once, whatever order its fields come back in and whatever its need recorded of the answer and the spend", async () => {
    const yeses = gateYeses(ledgerOf(roots.historyRoot));
    await yeses.asked(need);
    const answered = { ...need, subject: { ...call, approvalId: "appr_1" } };
    expect(await yeses.record(answered, "owner@example.com")).toBe(true);
    const reordered = { ...need, subject: { ...Object.fromEntries(Object.entries(answered.subject).toReversed()), usedAt: 5 } as QueuedNeed };
    expect((await yeses.spend(reordered))?.approver).toBe("owner@example.com");
    expect(await yeses.spend(answered)).toBeUndefined();
});

test.each(CHANGED)("a call %s since it was asked takes no yes, and one since its yes has none to spend", async (_how, changed) => {
    const yeses = gateYeses(ledgerOf(roots.historyRoot));
    expect(await yeses.record(need, "owner@example.com")).toBe(false);
    await yeses.asked(need);
    expect(await yeses.stands(changed)).toBe(false);
    expect(await yeses.record(changed, "owner@example.com")).toBe(false);
    // Asked is not allowed.
    expect(await yeses.spend(need)).toBeUndefined();
    expect(await yeses.record(need, "owner@example.com")).toBe(true);
    expect(await yeses.spend(changed)).toBeUndefined();
    expect((await yeses.spend(need))?.approver).toBe("owner@example.com");
});

test("the asks an older build left open are pinned once: one that appears in the file after that takes no yes", async () => {
    const yeses = gateYeses(ledgerOf(roots.historyRoot));
    await yeses.adopt(async () => [need]);
    const planted = { ...need, id: "need-planted" };
    await yeses.adopt(async () => [need, planted]);
    expect(await yeses.record(planted, "owner@example.com")).toBe(false);
    expect(await yeses.record(need, "owner@example.com")).toBe(true);
});
