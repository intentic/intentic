import { pickedWords } from "./pickedWords";

it(`takes a line somebody selected for what they look for, and no passage`, () => {
    expect(pickedWords({ toString: () => `  high water ` })).toBe(`high water`);
    for (const none of [``, `  `, `one\ntwo`, `x`.repeat(121)]) {
        expect(pickedWords({ toString: () => none })).toBeUndefined();
    }
    expect(pickedWords(null)).toBeUndefined();
});
