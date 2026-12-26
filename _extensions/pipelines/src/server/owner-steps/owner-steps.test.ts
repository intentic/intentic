import { ownerStepOf, pushedShaOf } from "./owner-steps.js";

// The lines a fix agent's closing message is read for (ci-fix.ts asks for both), however a model dresses them.
it.each<[string, string, string | undefined]>([
    [
        "the paragraph it opens",
        "Owner step: open the dashboard,\npaste the justification.\n\nThen re-run the workflow.",
        "open the dashboard, paste the justification.",
    ],
    ["one under markdown, further down", "Summary first.\n\n**Owner step:** set the `NPM_TOKEN` secret.", "set the `NPM_TOKEN` secret."],
    ["one in a list, in any case", "- owner STEP: renew the signing certificate", "renew the signing certificate"],
    ["one longer than a row carries, cut", `Owner step: ${"a".repeat(2_000)}`, `${"a".repeat(599)}…`],
    ["a mark with nothing after it", "Owner step:", undefined],
    ["no mark", "Fixed the typecheck in sandbox/src/ci.", undefined],
])("the owner step of %s", (_, closing, step) => {
    expect(ownerStepOf(closing)).toBe(step);
});

it.each<[string, string, string | undefined]>([
    ["its last line", "Fixed the parity test.\n\nPushed: 1a2b3c4d", "1a2b3c4d"],
    ["markdown around it", "**Pushed:** `ABCDEF1234567`", "abcdef1234567"],
    ["words after it", "- pushed: 1234567 to main", "1234567"],
    ["two pushes, of which the last is measured", "Pushed: 1111111\nthen a second fix\nPushed: 2222222", "2222222"],
    ["a push that was refused", "Pushed: nothing, the push was refused", undefined],
    ["prose about a push", "I pushed 1234567 to main", undefined],
])("the pushed commit in %s", (_, closing, sha) => {
    expect(pushedShaOf(closing)).toBe(sha);
});
