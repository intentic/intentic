import { type ActionApprovalSummary, blockedGroups, type PostApprovalSummary, waitsBehind } from "../../schemas/approvals.js";
import { actionTurnPrompt, publishTurnPrompt } from "../approvals-execution.js";

const action = (id: string, over: Partial<ActionApprovalSummary> = {}): ActionApprovalSummary => ({
    id,
    kind: "action",
    summary: `Message ${id}`,
    instructions: "Send it.",
    actsAs: "x-publish",
    status: "approved",
    ...over,
});
const post = (id: string, over: Partial<PostApprovalSummary> = {}): PostApprovalSummary => ({
    id,
    kind: "post",
    platform: "x",
    content: "hello",
    actsAs: "x-publish",
    status: "approved",
    ...over,
});

test("an approved item waits behind its role's running or blocked one, and behind nothing that is over", () => {
    const next = action("b");
    expect(waitsBehind(next, [action("a", { status: "running" }), next])?.id).toBe("a");
    expect(waitsBehind(next, [action("a", { status: "blocked" }), next])?.id).toBe("a");
    for (const status of ["approved", "proposed", "done", "failed"] as const) {
        expect(waitsBehind(next, [action("a", { status }), next])).toBeUndefined();
    }
    // Only what is approved is waiting to go at all.
    expect(waitsBehind(action("b", { status: "proposed" }), [action("a", { status: "running" })])).toBeUndefined();
});

test("a message that met a passcode holds back neither the role's posts, nor another role, nor work that needs no login", () => {
    const stopped = action("a", { status: "blocked" });
    expect(waitsBehind(post("p"), [stopped])).toBeUndefined();
    expect(waitsBehind(action("b", { actsAs: "travel" }), [stopped])).toBeUndefined();
    expect(waitsBehind(action("b", { actsAs: undefined }), [action("c", { actsAs: undefined, status: "blocked" })])).toBeUndefined();
    // Nor a post on another platform; the platform's spelling is not a difference.
    expect(waitsBehind(post("p", { platform: "reddit" }), [post("q", { status: "blocked" })])).toBeUndefined();
    expect(waitsBehind(post("p", { platform: "X" }), [post("q", { status: "blocked" })])?.id).toBe("q");
    // An act an extension carries out drives no browser.
    const performer = { extension: "intentic.e-urzad", digest: "0".repeat(64) };
    expect(waitsBehind(action("b", { performer }), [stopped])).toBeUndefined();
});

test("what one thing stopped is one group; items with no role are each their own", () => {
    const items = [
        action("a", { status: "blocked" }),
        action("b", { status: "blocked" }),
        post("p", { status: "blocked" }),
        action("c", { status: "blocked", actsAs: undefined }),
        action("d", { status: "blocked", actsAs: undefined }),
        action("e", { status: "failed" }),
    ];
    expect(blockedGroups(items).map((group) => group.map(({ id }) => id))).toEqual([["a", "b"], ["p"], ["c"], ["d"]]);
});

test("a turn is told its items are running already, and how to say a person is needed", () => {
    for (const prompt of [actionTurnPrompt([{ id: "a", summary: "Message them" }]), publishTurnPrompt([{ id: "a", platform: "x" }])]) {
        expect(prompt).not.toContain('set its "status" to "running"');
        expect(prompt).toContain('"status" is "running"');
        expect(prompt).toContain('"status":"blocked"');
        expect(prompt).toContain('"status":"done"');
        expect(prompt).toContain('"status":"failed"');
    }
});
