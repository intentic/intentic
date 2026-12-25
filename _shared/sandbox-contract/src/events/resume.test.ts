import { CONTINUATION_NOTE, RESUME_NOTES, resumeDisclosure, resumeNoteWith, resumeNoticeRow, withResumeNote, withoutResumeNote } from "./resume.js";
import { sandboxNoticeOf } from "./sandbox-notice.js";

// The prompt holds a blank line, to prove only the note's own separator is stripped.
const PROMPT = "ship the parser\n\nand the lexer";

// A mismatch leaks machine narration into the user's own words on screen, or loses the note's reason with it.
test.each(Object.entries(RESUME_NOTES))("the %s note comes off whole, with its tail or without, and says why the turn ran again", (reason, note) => {
    const told = resumeNoteWith(note, "The whole container restarted.\n\n/tmp was emptied.");
    for (const wrapped of [withResumeNote(PROMPT, note), withResumeNote(PROMPT, told)]) {
        expect(withoutResumeNote(wrapped)).toBe(PROMPT);
        // A second re-run adds nothing.
        expect(withResumeNote(wrapped, RESUME_NOTES.auth)).toBe(wrapped);
        const disclosure = resumeDisclosure(wrapped);
        if (disclosure?.kind === "notice") {
            // The row names its reason in this build's notice vocabulary, so a reader can word it.
            expect(sandboxNoticeOf(resumeNoticeRow(disclosure))).toMatchObject({ code: "resumed", params: { reason } });
        } else {
            // The answered case: what follows the note is the person's real answer, disclosed as theirs.
            expect([reason, disclosure]).toEqual(["answered", { kind: "note", note: { title: expect.any(String), text: note } }]);
        }
    }
});

test("a carried-on turn's note stands alone and leaves no words", () => {
    expect(withoutResumeNote(RESUME_NOTES.continued)).toBe("");
    expect(withoutResumeNote(CONTINUATION_NOTE)).toBe("");
    expect(withResumeNote(RESUME_NOTES.continued, RESUME_NOTES.limit)).toBe(RESUME_NOTES.continued);
});

test("a prompt that is no resume is left alone, and an absent tail adds nothing", () => {
    for (const prompt of ["just a question", ""]) {
        expect(withoutResumeNote(prompt)).toBe(prompt);
        expect(resumeDisclosure(prompt)).toBeUndefined();
    }
    expect(resumeNoteWith(RESUME_NOTES.restart, undefined)).toBe(RESUME_NOTES.restart);
});
