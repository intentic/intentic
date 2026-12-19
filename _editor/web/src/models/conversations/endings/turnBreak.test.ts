import { TURN_BREAK_POLICIES } from "@intentic/sandbox-contract/schemas/turn-break";
import { breakAnswers, breakLabel, breakOverride, effectivePolicy, sandboxPolicy } from "./turnBreak";

// One question per ending, in one vocabulary. These pin the two things every surface depends on: which answer is in
// force for a conversation, and which answers an ending may even be asked.

describe(`effectivePolicy`, () => {
    it(`lets a conversation's own answer override the sandbox's, for every ending`, () => {
        expect(effectivePolicy(`limit`, { limitPolicy: `move` }, { mode: `hands-on`, turnBreaks: {} })).toBe(`move`);
        expect(effectivePolicy(`outage`, { outagePolicy: `wait` }, { mode: `hands-off`, turnBreaks: {} })).toBe(`wait`);
        expect(effectivePolicy(`stopped`, { stopPolicy: `retry` }, { mode: `hands-on`, turnBreaks: {} })).toBe(`retry`);
    });

    it(`falls through to the sandbox's answer, and to waiting when neither has one`, () => {
        expect(effectivePolicy(`limit`, undefined, { mode: `hands-on`, turnBreaks: { limit: `resend` } })).toBe(`resend`);
        expect(effectivePolicy(`limit`, {}, {})).toBe(`wait`);
        expect(effectivePolicy(`outage`, undefined, undefined)).toBe(`wait`);
    });

    // A usage limit, an outage and a stop follow the sandbox's mode unless the owner answered one apart.
    it(`follows the mode where the owner gave no answer of their own`, () => {
        const handsOff = { mode: `hands-off`, turnBreaks: {} } as const;
        expect(sandboxPolicy(`limit`, handsOff)).toBe(`resend`);
        expect(sandboxPolicy(`outage`, handsOff)).toBe(`retry`);
        expect(sandboxPolicy(`stopped`, handsOff)).toBe(`retry`);
        expect(sandboxPolicy(`stopped`, { mode: `hands-off`, turnBreaks: { stopped: `wait` } })).toBe(`wait`);
        expect(sandboxPolicy(`limit`, { mode: `hands-on`, turnBreaks: {} })).toBe(`wait`);
        expect(breakOverride(`stopped`, { turnBreaks: { stopped: `wait` } })).toBe(`wait`);
        expect(breakOverride(`limit`, { turnBreaks: {} })).toBeUndefined();
    });

    // A sandbox from before the mode decided them still sends its three stored answers, and does what they say.
    it(`reads an older sandbox's stored answers where it sends no turnBreaks`, () => {
        expect(sandboxPolicy(`limit`, { limitPolicy: `resend` })).toBe(`resend`);
        expect(sandboxPolicy(`outage`, { mode: `hands-off`, outagePolicy: `wait` })).toBe(`wait`);
    });

    // Nothing ran behind a low-memory hold, so its default is to send once there is room, as the sandbox's settings say.
    it(`sends a low-memory hold by itself unless somebody said to wait`, () => {
        expect(effectivePolicy(`memory`, undefined, undefined)).toBe(`resend`);
        expect(effectivePolicy(`memory`, { memoryPolicy: `wait` }, { memoryPolicy: `resend` })).toBe(`wait`);
        expect(effectivePolicy(`memory`, {}, { memoryPolicy: `wait` })).toBe(`wait`);
    });

    // A memory kill's own answer rides the card (AgentSummary.memoryKillPolicy) as every other ending's does, so a
    // conversation that said to wait reads as waiting in every window, over the sandbox's default to resume.
    it(`reads a conversation's own answer to a memory kill over the sandbox's, which resumes by default`, () => {
        expect(effectivePolicy(`memoryKill`, undefined, undefined)).toBe(`resume`);
        expect(effectivePolicy(`memoryKill`, { memoryKillPolicy: `wait` }, { memoryKillPolicy: `resume` })).toBe(`wait`);
        expect(effectivePolicy(`memoryKill`, {}, { memoryKillPolicy: `wait` })).toBe(`wait`);
    });

    // The distinction a three-state override exists for: the card writing the sandbox's own value CLEARS the override
    // rather than freezing a copy of a default the conversation would then quietly stop following.
    it(`reads the sandbox's answer alone, so a writer can tell an override from a match`, () => {
        expect(sandboxPolicy(`limit`, { mode: `hands-on`, turnBreaks: { limit: `resend` } })).toBe(`resend`);
        expect(sandboxPolicy(`limit`, undefined)).toBe(`wait`);
    });
});

describe(`breakAnswers`, () => {
    // Mutually exclusive by construction: before this, four independent booleans could all be armed over the same wall.
    it(`offers exactly the answers the contract allows that ending`, () => {
        expect(breakAnswers(`outage`).map((answer) => answer.value)).toEqual([...TURN_BREAK_POLICIES.outage]);
        expect(breakAnswers(`stopped`).map((answer) => answer.value)).toEqual([...TURN_BREAK_POLICIES.stopped]);
    });

    // An answer nothing can act on is worse than one fewer: with no sibling account, there is nowhere to move to.
    it(`withholds the move until an account with room is named, and names it when there is one`, () => {
        expect(breakAnswers(`limit`).map((answer) => answer.value)).toEqual([`wait`, `resend`]);
        const withRoom = breakAnswers(`limit`, `second@b.c`);
        expect(withRoom.map((answer) => answer.value)).toEqual([...TURN_BREAK_POLICIES.limit]);
        expect(withRoom.at(-1)?.label).toContain(`second@b.c`);
    });

    it(`explains the same wait differently for the two ladders that share its name`, () => {
        const outage = breakAnswers(`outage`).find((answer) => answer.value === `retry`)?.note;
        const stopped = breakAnswers(`stopped`).find((answer) => answer.value === `retry`)?.note;
        expect(outage).not.toBe(stopped);
        expect(stopped).toContain(`three`);
    });
});

it(`names every ending, so the settings rows and the card's menu ask in the chat's words`, () => {
    expect([breakLabel(`limit`), breakLabel(`outage`), breakLabel(`stopped`), breakLabel(`memory`)]).toEqual([
        `Usage limit spent`,
        `Provider outage`,
        `Turn stopped short`,
        `Sandbox memory low`,
    ]);
});

describe(`the memory wall`, () => {
    // The same two answers as a spent allowance's, said about what a held message waits for: room, not a reset.
    it(`offers waiting or sending once memory frees up, in its own words`, () => {
        const answers = breakAnswers(`memory`);
        expect(answers.map((answer) => answer.value)).toEqual([...TURN_BREAK_POLICIES.memory]);
        expect(answers.map((answer) => answer.label)).toEqual([`Wait for me`, `Send when memory frees`]);
        expect(answers[1]?.brief).toBe(`Sends once memory frees up`);
        expect(breakAnswers(`memory`, `second@b.c`).map((answer) => answer.value)).toEqual([`wait`, `resend`]);
    });

});
