import { AgentTurnSchema } from "../schemas/agent.js";
import { deriveTitle, labelledTitle } from "./title.js";

// Titles deriveTitle produces; every row is a shape a naive collapse-and-cut-at-40 rule got noticeably wrong.
test.each([
    ["the ask, not the politeness in front of it", "Hey, can you please look at the flaky test", "Look at the flaky test"],
    ["a greeting whole when peeling it off would leave a fragment", "So what?", "So what?"],
    [
        "the sentence written around a paste",
        "The build is broken again.\n\n```\nError: ENOENT\n  at Object.openSync\n```",
        "The build is broken again",
    ],
    ["the ask below a greeting line", "Hey, quick one —\n\nWhy does the tab title truncate?", "Why does the tab title truncate?"],
    ["a path's basename", "Refactor _editor/web/src/composables/chat/conversation.ts", "Refactor conversation.ts"],
    ["a two-segment path whole, its only context", "Refactor src/foo.ts", "Refactor src/foo.ts"],
    ["a link's last meaningful segments", "Look at https://gitlab.com/acme/site/-/merge_requests/42", "Look at merge_requests/42"],
    ["the first sentence", "Fix the flaky test. It fails about one run in five.", "Fix the flaky test"],
    ["an abbreviation, which ends no sentence", "i.e. the derived title should survive", "i.e. the derived title should survive"],
    ["casing that carries meaning", "useAgents leaks a watcher on unmount", "useAgents leaks a watcher on unmount"],
    ["a script's own name, which a capital would misname", "test:integration gets 401 from Stripe", "test:integration gets 401 from Stripe"],
    ["what was pasted, when that is all there is", "```ts\nconst x = 1;\n```", "const x = 1;"],
    ["something, for a prompt with no letters", "!!!", "!!!"],
    ["the words after a quote", "> previous message\nWhat changed here?", "What changed here?"],
    [
        "the instruction behind past-work narration",
        "We've just landed the fleet board.\n\nRename the Attention lane to Blocked.",
        "Rename the Attention lane to Blocked",
    ],
    [
        "narration, when nothing behind it is plainly the ask",
        "We migrated the board to SSE last week. It feels slower since.",
        "We migrated the board to SSE last week",
    ],
    [
        "a problem report, whatever advice follows it",
        "The fleet board flickers when agents land. Check the broadcast path.",
        "The fleet board flickers when agents land",
    ],
    ["the words without their control characters", "Fix\u0000 the\u200b bug", "Fix the bug"],
])("titles with %s", (_what, prompt, title) => {
    expect(deriveTitle(prompt)).toBe(title);
});

test.each([
    ["Fix CI: Bump the Stripe SDK", { subject: "Fix CI", detail: "Bump the Stripe SDK" }],
    ["Revue de code : la page de paiement", { subject: "Revue de code", detail: "la page de paiement" }],
    ["Ada: is it down? see http://a.example: now", { subject: "Ada", detail: "is it down? see http://a.example: now" }],
    ["Open http://localhost:5173 and look", undefined],
    ["Why the daily report that finance reads goes out late: a look", undefined],
    ["Tidy the imports", undefined],
])("%s is a label and what it is about: %o", (title, pieces) => {
    expect(labelledTitle(title)).toEqual(pieces);
});

test("cuts on a word boundary instead of mid-syllable", () => {
    const prompt = "Why does the tab title truncate mid-word even though the strip clearly still has unused horizontal room?";
    const title = deriveTitle(prompt);
    const kept = title.slice(0, -1);

    expect(title.endsWith("…")).toBe(true);
    expect(prompt.startsWith(kept)).toBe(true);
    expect(prompt[kept.length]).toBe(" ");
});

test("never cuts an emoji in half", () => {
    expect(deriveTitle(`ab ${"😀".repeat(60)}`).isWellFormed()).toBe(true);
});

// The browser stores the title before sending, so one a character past the schema's cap wedges every retry.
test("keeps a cut it cannot put on a word boundary inside what a turn may carry", () => {
    for (const prompt of [
        `Investigate ${"X".repeat(120)} please`,
        `I have hit the "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS" limit of 20. Make it configurable at /sandbox/agent`,
    ]) {
        expect(AgentTurnSchema.safeParse({ prompt, title: deriveTitle(prompt) }).success).toBe(true);
    }
});
