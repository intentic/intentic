import { holdsTerm } from "./holdsTerm";

// A subagent's title, a held wake's payload and a run's request are matched here, as the daemon matches a conversation:
// the ends of a text stand in for the spaces of a spelled-out word, and a line break is a space.
it(`finds a word at a text's ends and a term across a line break, under the case rule asked for`, () => {
    expect([holdsTerm(`ui polish`, ` ui `, false), holdsTerm(`rebuild it`, ` ui `, false)]).toEqual([true, false]);
    expect(holdsTerm(`port the\n  parser`, `the parser`, false)).toBe(true);
    expect([holdsTerm(`FROM the top`, `from`, false), holdsTerm(`FROM the top`, `from`, true)]).toEqual([true, false]);
});
