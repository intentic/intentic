import { leftOpenId, leftOpenLines, leftOpenPart, onlyShips } from "./left-open-read.js";

// Closings as agents in this workspace wrote them (2026-12-17 audit, conversation plate-8zb4), trimmed.
const SECTION = [
    "Fixed the refusal notice on the Desktop toggles. 312 of the 380 related tests pass.",
    "",
    "## Not done",
    "",
    "- **Skills switches** (Instructions → Skills) can still hold a refused click without saying why. They need a separate fix.",
    "- Nothing is committed.",
    "",
    "Replays: [morning session](https://example.test/1).",
].join("\n");

const BOLD_LEAD = [
    "- **The Run dialog no longer shows an empty list when it couldn't read the computer.**",
    "",
    "**Not done: input to the program, or a shell on the machine afterwards.** Typing into the program needs the machine agent to host a real terminal there. That's a bigger piece of work.",
    "",
    "The new tests pass: machine `programs` and `stop-all` (26).",
].join("\n");

const IN_PROSE = "The commit box is fixed. The Save panel still needs a separate fix for narrated subjects, which lives in commitMessage.ts.";

const CLEAN = [
    "Fixed: the model switch now applies to the next turn.",
    "",
    "- `switchAccount` refuses an account of another provider.",
    "- Tests: 14 pass.",
].join("\n");

describe("leftOpenPart", () => {
    test("reads a section under its own heading, and only that section", () => {
        const part = leftOpenPart(SECTION);
        expect(part).toContain("Skills switches");
        expect(part).toContain("Nothing is committed");
        expect(part).not.toContain("Replays");
        expect(part).not.toContain("312 of the 380");
    });

    test("reads a bold lead that opens its own paragraph", () => {
        const part = leftOpenPart(BOLD_LEAD);
        expect(part).toContain("input to the program");
        expect(part).not.toContain("The new tests pass");
    });

    test("reads a sentence that says it inside other prose", () => {
        expect(leftOpenPart(IN_PROSE)).toBe(IN_PROSE);
    });

    test.each([
        CLEAN,
        "## Still open\n\nNothing is left open: the review found no more.",
        "Remaining risk is low; the migration is reversible.",
        "Fixed the picker.\n\n**Left for you:**\n- Commit and deploy the documentation changes.\n- Nothing is committed.",
        "",
    ])("finds nothing in a closing that leaves nothing: %s", (closing) => {
        expect(leftOpenPart(closing)).toBeUndefined();
    });

    test.each(["**Still open:**", "### What's left", "Left for you:", "**Follow-ups**", "## Next steps"])("knows the lead %s", (lead) => {
        expect(leftOpenPart(`Done with the parser.\n\n${lead}\n- wire the emitter into build.ts`)).toContain("wire the emitter");
    });
});

describe("leftOpenLines", () => {
    test("makes each list item one line, without its markup", () => {
        expect(leftOpenLines(leftOpenPart(SECTION) ?? "")).toEqual([
            "Skills switches (Instructions → Skills) can still hold a refused click without saying why. They need a separate fix.",
        ]);
    });

    test("keeps the words after a bold lead and drops the lead's own markup", () => {
        const [first] = leftOpenLines(leftOpenPart(BOLD_LEAD) ?? "");
        expect(first).toMatch(/^Not done: input to the program/u);
        expect(first).not.toContain("**");
    });

    test("cuts a long item and a long list", () => {
        const part = Array.from({ length: 12 }, (_, index) => `- item ${String(index)} ${"x".repeat(300)}`).join("\n");
        const lines = leftOpenLines(part);
        expect(lines).toHaveLength(8);
        expect(lines[0]?.length).toBeLessThanOrEqual(240);
    });
});

// Items sorted from this workspace's closings of 2026-12-21 and 22.
describe("onlyShips", () => {
    test.each([
        "Commit changes",
        "Commit and deploy the documentation changes",
        "landing, commit, rebuild, deploy",
        "Land the build fixes so rog's copy picks them up",
        "Land market-dqn5's editor build fix",
        "Rebuild or restart the daemon for the fix to apply",
        "Nothing is committed.",
        "This still needs landing and has not been deployed",
    ])("drops %s", (text) => {
        expect(onlyShips(text)).toBe(true);
    });

    test.each([
        "Commit box still shows the old subject",
        "Push button does nothing on a detached checkout",
        "Land strip hides its button on touch",
        "Deploy the platform before the new sandbox image if HOSTED_CANARY_MINUTES is on",
        "Mark the commit as breaking: old sandbox-to-sandbox routes are gone",
        "Decide whether to publish native Android and iOS apps",
        "Update the GitHub About box, organization description and social preview image",
        "It drops the last line when nothing is committed yet",
    ])("keeps %s", (text) => {
        expect(onlyShips(text)).toBe(false);
    });
});

test("an item's id is the same for the same words, however they are marked up", () => {
    expect(leftOpenId("Wire the emitter.")).toBe(leftOpenId("wire the  emitter"));
    expect(leftOpenId("Wire the emitter.")).not.toBe(leftOpenId("Wire the lexer."));
});
