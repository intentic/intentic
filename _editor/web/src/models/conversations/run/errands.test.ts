import { LAND_FIX_OPENING } from "@intentic/sandbox-contract/events/land-breakage";
import { RESUME_NOTES, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import { TurnErrandSchema } from "@intentic/sandbox-contract/schemas/speaker";
import { VERIFY_NUDGE_OPENING } from "@intentic/sandbox-contract/events/verify-nudge";
import { type Errand, errandBody, errandLine, errands, errandOf } from "./errands";

/* Errand classification keeps app-generated prose out of user turns. */

const errand = errands().landConflict;
const user = (text: string) => ({ id: 1, role: `user`, text }) as const;

describe(`errandOf`, () => {
    it(`recognises a composed errand by the opening it was composed from`, () => {
        expect(errandOf(user(`${errand.opening}\n\nwhatever this instance had to say`))?.opening).toBe(errand.opening);
    });

    // A turn the daemon restarted repeats its prompt behind a note explaining why (events.ts). It is the same
    // chore, still deferring to the same question, and nothing else on the hydrate path strips that note.
    it(`sees through the note a resumed turn carries`, () => {
        for (const note of Object.values(RESUME_NOTES)) {
            expect(errandOf(user(withResumeNote(`${errand.opening}\n\nblocked`, note)))?.opening, note).toBe(errand.opening);
        }
    });

    it(`is not fooled by prose that merely mentions one, or by the agent quoting it back`, () => {
        expect(errandOf(user(`the land failed again — ${errand.opening}`))).toBeUndefined();
        expect(errandOf(user(`rebase onto main and resolve the conflicts`))).toBeUndefined();
        expect(errandOf({ id: 1, role: `assistant`, text: errand.opening })).toBeUndefined();
        expect(errandOf(user(``))).toBeUndefined();
    });
});

// The first prompt of a fresh conversation the DAEMON used to start on a failed check after a land. Nothing starts one any
// more, but transcripts hold them: composed here the way the daemon composed it (its opening, then the evidence), so a
// reworded opening on either side fails rather than filing the brief as the user's words.
it(`recognises the brief a fresh fix-up was started with, through the contract's own reader`, () => {
    const brief = [LAND_FIX_OPENING, `\`pnpm verify\` in \`web\` failed on:`, `- web/src/pages/changelog.test.ts › lists every release`].join(`\n\n`);
    const found = errandOf(user(brief));
    expect(found?.opening).toBe(LAND_FIX_OPENING);
    expect(found?.label).toBe(errands().landFix.label);
    expect(found?.icon).toBe(`wrench`);
    expect(errandOf(user(withResumeNote(brief, Object.values(RESUME_NOTES)[0]!)))?.opening).toBe(LAND_FIX_OPENING);
});

// Nothing sends a verify nudge any more, but transcripts already hold them, and they must go on reading as the sandbox's.
it(`still recognises the retired verify nudge in older transcripts`, () => {
    expect(errandOf(user(`${VERIFY_NUDGE_OPENING}\n\nThis turn changed code and no check has passed since the last edit.`))?.opening).toBe(VERIFY_NUDGE_OPENING);
});

// Two errands sharing an opening would make the pair unresolvable, and the registry is where a new one is
// added, so the uniqueness it depends on is checked over whatever it currently holds, not over today's two.
it(`gives every errand an opening no other errand's prompt starts with`, () => {
    const openings = Object.values(errands() as Record<string, Errand>).flatMap((entry) => (entry.opening === undefined ? [] : [entry.opening]));
    for (const opening of openings) {
        expect(openings.filter((other) => other.startsWith(opening) || opening.startsWith(other))).toEqual([opening]);
    }
});

// 2026-12-15: a subagent's news the chat had no reader for drew as the owner's bubble, three times over. Whatever the
// sandbox says that nothing has words for is still the sandbox's: one line of its opening sentence, the words behind it.
it(`reads any other words the sandbox spoke as the sandbox's, never the owner's`, () => {
    const said = {
        ...user(`Your subagent \`sub-x7\` ("HTTP/1.1: batching") has news nobody taught the chat yet. Do something about it.\n\nMore.`),
        speaker: { kind: `sandbox`, source: `subagents` },
    } as const;
    const found = errandOf(said);
    expect(found?.label).toBe(`From the sandbox`);
    expect(errandLine(found!, said)).toEqual({ label: `From the sandbox`, detail: `Your subagent sub-x7 ("HTTP/1.1: batching") has news nobody taught the chat yet.` });
    // A person's words, the same words or not, and a resume note standing alone are not.
    expect(errandOf({ ...said, speaker: { kind: `person`, email: `a@b.c` } })).toBeUndefined();
    expect(errandOf({ ...user(withResumeNote(``, Object.values(RESUME_NOTES)[0]!)), speaker: { kind: `sandbox` } })).toBeUndefined();
});

// Rows name their errand now, so what the sandbox composed without an opening (a push or CI fix, its nudge, a held failure's
// note) no longer reads as the owner's words, and a row's own name wins over whatever its text happens to open with.
it(`reads the errand a row names before its text`, () => {
    expect(errandOf({ ...user(`Fix what the push checks found in web.`), errand: `push-fix` })?.label).toBe(errands().pushFix.label);
    expect(errandOf({ ...user(`Carry on from where you left off.`), errand: `ci-fix-nudge` })?.label).toBe(errands().ciFix.label);
    expect(errandOf({ ...user(`Main failed on what you are working on.`), errand: `land-held` })?.label).toBe(errands().landHeld.label);
    expect(errandOf({ ...user(`${LAND_FIX_OPENING}\n\nmore`), errand: `land-fix-nudge` })?.label).toBe(errands().landFix.label);
    expect(errandOf(user(`Carry on from where you left off.`))).toBeUndefined();
});

// 2026-12-02: every later failure said to main's fix agent drew as the owner's own bubble, since the Pipelines extension
// never named its errand. Such a row is read by its opening, and its line names the jobs rather than "Sent by the
// sandbox" again on every row of a long fix.
it(`reads a CI fix's words from before they were named, and says the jobs they name`, () => {
    const followUp = user(
        `More of main's CI failed: run 46758128754 failed 2 jobs: "verify-core / verify", "verify-platform / verify", on main of "intentic". It is a later run, at commit 176fb5c.`,
    );
    const found = errandOf(followUp);
    expect(found?.label).toBe(errands().ciFix.label);
    expect(errandLine(found!, followUp)).toEqual({ label: `Main's CI failed again`, detail: `verify-core / verify, verify-platform / verify` });
    const many = user(`Main's CI is failing: run 41 failed 5 jobs: "a", "b", "c", "d", "e", on main of "web". The run has finished.`);
    expect(errandLine(errandOf(many)!, many)).toEqual({ label: errands().ciFix.label, detail: `a, b, c and 2 more` });
    // A row naming no jobs keeps the errand's own words.
    const nudge = { ...user(`Carry on from where you left off.`), errand: `ci-fix-nudge` as const };
    expect(errandLine(errandOf(nudge)!, nudge)).toEqual({ label: errands().ciFix.label, detail: errands().ciFix.detail });
});

// A log read as prose runs its lines together, and one that printed a fence of its own must not end the block early.
it(`reads a prompt as markdown, its evidence as a log`, () => {
    const failed = user(`Fix it.\n\n--- what failed ---\nError: a\n\`\`\`\nError: b`);
    expect(errandBody(failed)).toBe(`Fix it.\n\n**What failed**\n\n\`\`\`\`log\nError: a\n\`\`\`\nError: b\n\`\`\`\``);
    const step = user(`Do it.\n\n--- the owner step your last turn ended on ---\nPlug \`omen\` in.`);
    expect(errandBody(step)).toBe(`Do it.\n\n**The owner step your last turn ended on**\n\nPlug \`omen\` in.`);
    expect(errandBody(user(`Capacity is back.`))).toBe(`Capacity is back.`);
});

// Every kind the sandbox can name has its entry, or a row naming it would read as the owner's words after all.
it(`has an entry for every errand a row can name`, () => {
    const named = Object.values(errands() as Record<string, Errand>).flatMap((entry) => entry.kinds);
    expect([...named].sort()).toEqual([...TurnErrandSchema.options].sort());
});
