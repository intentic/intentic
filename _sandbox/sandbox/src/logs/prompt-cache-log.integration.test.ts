import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PromptCacheLine, promptCacheAnswer, promptCacheLineOf, recordPromptCache, siteLabel } from "./prompt-cache-log.js";

// The `cache` diagnostics answer over lines the gateway wrote: each conversation's requests by class and its costliest
// mutation sites, the conversation that wasted most first; for one named conversation, its newest mutations too.

const MINUTE = 60_000;

const line = (at: number, conversationId: string, fields: Partial<PromptCacheLine>): PromptCacheLine => ({
    at,
    conversationId,
    lane: "main",
    model: "claude-opus-5",
    class: "extends",
    blocks: 40,
    shared: 38,
    status: 200,
    read: 50_000,
    written: 1_000,
    input: 3,
    ...fields,
});

const SYSTEM_2 = { class: "mutated", site: { kind: "system", index: 2 }, shared: 3, dropped: 37, read: 0, written: 60_000 } as const;
const LAST_MESSAGE = { class: "mutated", site: { kind: "message", index: 38, role: "user", types: ["text", "tool_result"] }, dropped: 1, written: 2_000 } as const;

const recorded = async (lines: readonly PromptCacheLine[]): Promise<string> => {
    const root = mkdtempSync(join(tmpdir(), "prompt-cache-"));
    for (const each of lines) {
        await recordPromptCache(join(root, "logs"), each);
    }
    return root;
};

test("every conversation's requests by class and its costliest mutation sites, the costliest conversation first", async () => {
    const root = await recorded([
        line(1 * MINUTE, "quiet-c", { class: "new", shared: 0 }),
        line(2 * MINUTE, "quiet-c", {}),
        line(3 * MINUTE, "busy-c", {}),
        line(4 * MINUTE, "busy-c", SYSTEM_2),
        line(5 * MINUTE, "busy-c", LAST_MESSAGE),
        line(6 * MINUTE, "busy-c", SYSTEM_2),
        line(7 * MINUTE, "busy-c", { class: "expired", written: 30_000, gapMs: 400_000 }),
    ]);
    const answer = await promptCacheAnswer(root, { window: { now: 10 * MINUTE } });
    const rows = answer.split("\n");
    expect(rows[0]).toBe("7 model requests in everything kept, in 2 conversations.");
    const busy = rows.findIndex((row) => row.startsWith("busy-c: "));
    expect(rows[busy]).toBe(
        "busy-c: 5 requests: extends 1, expired 1, mutated 3, new 0; cache read 150,000, written 153,000 (122,000 after a mutation); by lane main 5",
    );
    expect(rows.slice(busy + 1, busy + 3)).toEqual([
        "  system block 2: 2×, 120,000 written",
        "  message, user (text, tool_result), 1 block from the earlier request's end: 1×, 2,000 written",
    ]);
    expect(rows[busy + 3]).toBe("quiet-c: 2 requests: extends 1, expired 0, mutated 0, new 1; cache read 100,000, written 2,000 (0 after a mutation); by lane main 2");
    expect(answer).not.toContain("Newest");
});

test("a named conversation lists its newest mutations one by one", async () => {
    const root = await recorded([line(1 * MINUTE, "busy-c", SYSTEM_2), line(2 * MINUTE, "busy-c", { ...LAST_MESSAGE, gapMs: 12_000 }), line(3 * MINUTE, "other-c", SYSTEM_2)]);
    const answer = await promptCacheAnswer(root, { window: { now: 10 * MINUTE }, conversationId: "busy-c" });
    expect(answer).not.toContain("other-c");
    expect(answer.split("\n").slice(-3)).toEqual([
        "Newest 2 mutations:",
        "1970-01-01T00:02:00.000Z  main  claude-opus-5  message, user (text, tool_result), 1 block from the earlier request's end (message 38); 38 of 40 blocks kept, 12s after, 2,000 written",
        "1970-01-01T00:01:00.000Z  main  claude-opus-5  system block 2; 3 of 40 blocks kept, 60,000 written",
    ]);
});

test("with nothing recorded the answer says what it reads and why it may be empty", async () => {
    const root = mkdtempSync(join(tmpdir(), "prompt-cache-"));
    expect(await promptCacheAnswer(root, { window: { now: MINUTE } })).toBe(
        "No model requests recorded in everything kept. Only requests the privacy gateway forwards are read, which is a runtime's traffic while the privacy shield masks or watches.\nprompt-cache.jsonl does not exist yet.",
    );
});

test("a site is worded the same for every request that broke there", () => {
    expect(siteLabel({ site: { kind: "tools" }, tools: { before: 61, after: 63 } })).toBe("tools: 61 → 63 tools");
    expect(siteLabel({ site: { kind: "tools" }, tools: { before: 61, after: 61 } })).toBe("tools: a definition changed");
    expect(siteLabel({ site: { kind: "settings" } })).toBe("tool_choice or thinking");
    expect(siteLabel({ dropped: 2 })).toBe("cut short: the earlier request's last 2 blocks left off");
});

test("a gateway reading becomes a line stamped first, its usage beside it", () => {
    const kept = promptCacheLineOf({
        at: 5,
        conversationId: "c-1",
        reading: { class: "mutated", lane: "main", model: "claude-opus-5", blocks: 9, shared: 2, site: { kind: "system", index: 1 }, dropped: 7 },
        status: 200,
        usage: { read: 0, written: 900, input: 2 },
    });
    expect(JSON.stringify(kept)).toBe(
        '{"at":5,"conversationId":"c-1","class":"mutated","lane":"main","model":"claude-opus-5","blocks":9,"shared":2,"site":{"kind":"system","index":1},"dropped":7,"status":200,"read":0,"written":900,"input":2}',
    );
});
