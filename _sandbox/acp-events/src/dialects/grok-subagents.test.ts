import { reportOf } from "./grok-subagents.js";

test.each([
    ["Grok's machine blocks", "<subagent_meta>{\"id\":1}</subagent_meta>Done: 3 files.<subagent_result>raw</subagent_result>", "Done: 3 files."],
    ["a block up to the first closer of its own kind", "a<subagent_meta>x</subagent_result>y</subagent_meta>b</subagent_meta>c", "ab</subagent_meta>c"],
    ["a block holding one of the other kind", "a<subagent_meta>x<subagent_result>y</subagent_result>z</subagent_meta>b", "ab"],
    ["the other kind after an opener with no closer, which stands", "a<subagent_meta>b<subagent_result>c</subagent_result>d", "a<subagent_meta>bd"],
    ["everything, when nothing else was said", "<subagent_result>x</subagent_result>  ", undefined],
])("a report is cut of %s", (_cut, answer, report) => {
    expect(reportOf(answer)).toBe(report);
});

test("many openers with no closer are read in one pass, not one per opener", () => {
    // No clock: a pattern scanning to the end from each opener is quadratic on this and runs past the test's own timeout.
    expect(reportOf("<subagent_meta>".repeat(200_000))?.length).toBe(4_000);
});
