// The grades a typed word earns against a name, pinned on the names that made them necessary.
import { MATCH, bestMatch, matchLevel } from "./matchLevel";

it(`grades exact, then the name's own start, then a whole word, then a word start, then letters inside a word`, () => {
    expect(matchLevel(`high`, `High`)).toBe(MATCH.exact);
    expect(matchLevel(`hi`, `High`)).toBe(MATCH.prefix);
    expect(matchLevel(`high`, `Gemini 4 Hydrogen (High)`)).toBe(MATCH.word);
    expect(matchLevel(`high`, `X-High`)).toBe(MATCH.word);
    // A case change starts a word but does not end one: "High" in "HighSpeed" is a start, not the whole word.
    expect(matchLevel(`high`, `Kimi K2.7 Code HighSpeed`)).toBe(MATCH.wordStart);
    expect(matchLevel(`speed`, `Kimi K2.7 Code HighSpeed`)).toBe(MATCH.word);
    expect(matchLevel(`igh`, `High`)).toBe(MATCH.infix);
    expect(matchLevel(`low`, `High`)).toBe(MATCH.none);
    expect(matchLevel(``, `High`)).toBe(MATCH.none);
});

it(`ignores separators on both sides, as the pickers always have`, () => {
    expect(matchLevel(`gpt5`, `GPT-5`)).toBe(MATCH.exact);
    expect(matchLevel(`sonnet45`, `Claude Sonnet 4.5`)).toBe(MATCH.word);
    // A version is one word: "opus 5" is whole in "Claude Opus 5" and only a start in "Claude Opus 5.5".
    expect(matchLevel(`opus-5`, `Claude Opus 5`)).toBe(MATCH.word);
    expect(matchLevel(`opus-5`, `Claude Opus 5.5`)).toBe(MATCH.wordStart);
});

it(`takes the best place a word occurs, not the first`, () => {
    // "high" first sits inside "thigh", then opens a word.
    expect(matchLevel(`high`, `Thigh High`)).toBe(MATCH.word);
});

it(`caps a match found only in a secondary field below any of the row's own names`, () => {
    expect(bestMatch(`codex`, [`GPT 5.1`, `gpt-5.1`], [`Codex`])).toBe(MATCH.related);
    expect(bestMatch(`ode`, [`GPT 5.1`], [`Codex`])).toBe(MATCH.infix);
    expect(bestMatch(`gpt`, [`GPT 5.1`], [`Codex`])).toBe(MATCH.prefix);
});
