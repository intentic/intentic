import { asksForSecret, asksYesNo, handlesIn, leftOpenId, leftOpenLines, leftOpenPart, metBy, namedBy, onlyShips, questionsIn, saysNothingLeft } from "./left-open-read.js";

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

    test.each(["**Your call:**", "## Decisions for you", "Questions for you:", "### What I need from you"])("knows the lead %s, which asks", (lead) => {
        expect(leftOpenPart(`Done with the parser.\n\n${lead}\n- keep the old names or drop them`)).toContain("keep the old names");
    });

    // This product has question cards and decision rows of its own, which a closing names without asking anything.
    test("does not take a heading about questions for one that asks them", () => {
        expect(leftOpenPart("## Question cards\n\nThey fold now, and keep what was typed.")).toBeUndefined();
    });

    test("a question is part of it once, whether its section or its own words brought it in", () => {
        expect(leftOpenPart("Built it.\n\n**Questions for you**\n1. Should the export keep the old column names?")).toBe(
            "**Questions for you**\n1. Should the export keep the old column names?",
        );
    });
});

// 2026-12-22 to 24: of 53 closings that asked something, 27 got no note.
describe("questionsIn", () => {
    test.each([
        ["Done. Should I drop the old column? It has been unused since May.", ["Should I drop the old column?"]],
        ["**Which account should it use?** Both are signed in.", ["Which account should it use?"]],
        ["Built it.\n\n1. Is 30 days the right retention?\n2. Do you want the export too?", ["Is 30 days the right retention?", "Do you want the export too?"]],
    ])("reads what is asked of the reader: %s", (closing, asked) => {
        expect(questionsIn(closing)).toEqual(asked);
    });

    test.each([
        "Why did it fail? The cache was stale, and now it is cleared.",
        "## Why did it fail?\n\nThe cache was stale.",
        'The dialog now says "Delete this file?" before it deletes.',
        "`a ? b : c` reads better there.",
        "```ts\nconst ok = ready ? 1 : 2; // why?\n```",
        "> Should I drop it?\n\nDropped, as you said.",
        "Fixed. Should I land it?",
        "Fixed. Want me to commit and push this?",
    ])("leaves a question that is not put to the reader, or that only asks to ship: %s", (closing) => {
        expect(questionsIn(closing)).toEqual([]);
    });
});

describe("saysNothingLeft", () => {
    test.each(["All fixed. Nothing is left to do here.", "Done.\n\n- No open items."])("%s", (closing) => {
        expect(saysNothingLeft(closing)).toBe(true);
    });

    test.each(["Nothing is left to do except the release.", "Fixed it. Tests pass."])("not: %s", (closing) => {
        expect(saysNothingLeft(closing)).toBe(false);
    });
});

describe("leftOpenLines", () => {
    test("makes each list item one line, without its markup", () => {
        expect(leftOpenLines(leftOpenPart(SECTION) ?? "")).toEqual([
            "Skills switches (Instructions → Skills) can still hold a refused click without saying why. They need a separate fix.",
        ]);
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
        "Build and deploy the public demo site so the new view appears there.",
        "Commit changes",
        "Commit and deploy the documentation changes",
        "landing, commit, rebuild, deploy",
        "Land the build fixes so rog's copy picks them up",
        "Land market-dqn5's editor build fix",
        "Rebuild or restart the daemon for the fix to apply",
        "Nothing is committed.",
        "This still needs landing and has not been deployed",
        "Should I land it?",
        "OK to push this now?",
        "Do you want me to commit and push the changes?",
        // Pressed on a card of the same chat, and asked for all the same (2026-12-29 and 30).
        `Press Accept on the "Kept separate" card in the chat so the lock screen and PIN change can land on its branch.`,
        "Press Accept on this conversation's card so the finished work can land.",
        "Press Accept on this chat's card once to land the work and corrected instructions.",
        `Press "Accept" on the "Kept separate" line (or on the conversation's card under Agents) to accept the change before the OS release.`,
        `Accept the kept-separate change using the "Kept separate" line above the message box or the Accept button on this conversation's card under Agents.`,
        "Press **Land now** on its card",
    ])("drops %s", (text) => {
        expect(onlyShips(text)).toBe(true);
    });

    test.each([
        "Build and deploy the public demo site before the new image",
        "Build a new demo site and deploy it",
        "Commit box still shows the old subject",
        "Push button does nothing on a detached checkout",
        "Land strip hides its button on touch",
        "Deploy the platform before the new sandbox image if HOSTED_CANARY_MINUTES is on",
        "Mark the commit as breaking: old sandbox-to-sandbox routes are gone",
        "Decide whether to publish native Android and iOS apps",
        "Should I merge the two settings pages?",
        "Should I push the release back a week?",
        "Update the GitHub About box, organization description and social preview image",
        "It drops the last line when nothing is committed yet",
        "Press Accept on the card, then retry the release",
        "Press Accept in this chat before the release is retried",
        "Press Accept on the cookie dialog",
        "Accept the changed terms on the provider's site",
        "Press Retry on the Intentic OS beta card to start the release",
    ])("keeps %s", (text) => {
        expect(onlyShips(text)).toBe(false);
    });
});

describe("metBy", () => {
    test.each([
        ["Land the change", "land"],
        ["Decide whether to land the parser change", "land"],
        ["Approve the merge", "land"],
        ["Push the branch to GitHub", "push"],
    ] as const)("%s is met by a %s", (text, happened) => {
        expect(metBy(text, happened)).toBe(true);
    });

    test.each([
        ["Land it, then press Update on the laptop", "land"],
        ["Pick what the landing page says", "land"],
        ["Commit box colour: grey or blue", "land"],
        ["Push the branch to GitHub", "land"],
        ["Sign in to the registry", "push"],
    ] as const)("%s is not met by a %s", (text, happened) => {
        expect(metBy(text, happened)).toBe(false);
    });
});

// As this sandbox's small model worded them, 2026-12-23 to 26: every one of these it filed as an open question.
describe("asksYesNo", () => {
    test.each([
        "Is 45 minutes the right minimum for starting subagents",
        "can I delete the test leftovers (about 4 GB in /tmp and some small files in /history)",
        "do you want these three background costs reduced (polling in visible window, 8 MiB read-ahead)",
        "should the 10-second limit for outside edits be raised to 2 minutes to reduce noise",
        "Remove ic_board_chevron, ic_board_external and ic_board_grid icons too?",
        "Cancel the blocking run 51899093084 instead of waiting for GitHub to drop it?",
        "Should I tell you when it lands?",
        "Czy mam usunąć starą kolumnę?",
    ])("yes or no answers: %s", (question) => {
        expect(asksYesNo(question)).toBe(true);
    });

    test.each([
        "what should the 90-day limit on activity be, since the update deletes older entries",
        "How do you want to announce it?",
        "Will you correct or delete your 23 December chart?",
        "Which variant to use (A, B, C, or a mix)",
        "When to restart everything on rog to add 80 GB",
        "Can you say which account the export should use?",
        "Decide on the tab lock suggestion",
        "Czy usunąć kolumnę, czy ją zostawić?",
        "Które konto ma być użyte?",
    ])("more than yes or no is wanted: %s", (question) => {
        expect(asksYesNo(question)).toBe(false);
    });
});

describe("asksForSecret", () => {
    test.each([
        "Provide sudo password to clear old CI leftovers",
        "Please paste the npm token",
        "I need the PIN of the card reader",
        "What is the API key for the staging account?",
        "Send me the one-time code from the SMS",
        "Podaj hasło do serwera",
    ])("is handed over: %s", (text) => {
        expect(asksForSecret(text)).toBe(true);
    });

    test.each([
        "Type the PIN on jurek",
        "Save offline copies of the signing key",
        "Rotate the leaked token",
        "Press the key on the panel",
        "Give the code another look",
        "Provide feedback on the new layout",
        "Which page should the password field go on?",
    ])("is only spoken of: %s", (text) => {
        expect(asksForSecret(text)).toBe(false);
    });

    test("work that says it needs one takes one; asked of a person, the same words do not", () => {
        const text = "Clear the CI leftovers, which needs your sudo password";
        expect([asksForSecret(text, true), asksForSecret(text)]).toEqual([true, false]);
    });
});

test("a conversation is named by its handle", () => {
    expect(handlesIn("Answer fawn-8r92's card, then sub-otter-k7mq's; fawn-8r92 waits.")).toEqual(["fawn-8r92", "sub-otter-k7mq"]);
});

describe("namedBy", () => {
    test.each([
        ["Delete the test secret on the Secrets page", "Remove the test secret on the Secrets page, since only a person can delete it."],
        ["Should the old column be dropped?", "Drop the old column"],
        ["Can I cancel last night's nightly run (51927016070)?", "Cancel last night's nightly run 51927016070"],
        ["Czy mam usunąć starą kolumnę?", "Usunąć starą kolumnę"],
    ])("%s names %s", (asked, text) => {
        expect(namedBy(asked, text)).toBe(true);
    });

    test.each([
        ["Should the old column be dropped?", "Drop the old column and its index"],
        ["Which variant should it use: A, B or C?", "Fix the seam on Workspace"],
        ["Shall I fix the upload error?", "The unfixed error shown when signing in."],
        ["Shall I fix the upload error?", "The unfixed upload error on another server."],
        ["Can I do it?", "Do it for all"],
    ])("%s does not name %s", (asked, text) => {
        expect(namedBy(asked, text)).toBe(false);
    });
});

test("an item's id is the same for the same words, however they are marked up", () => {
    expect(leftOpenId("Wire the emitter.")).toBe(leftOpenId("wire the  emitter"));
    expect(leftOpenId("Wire the emitter.")).not.toBe(leftOpenId("Wire the lexer."));
});
