import { digitsOf, firstLinesOf } from "../firstLines";

// The rows a file shows before its editor stands: where they sit has to be where the editor then puts them, or the text
// jumps under the reader as the editor arrives.

const SOFT = /\u200B/g;
const wordsOf = (code: string): readonly string[] => firstLinesOf(code).map(({ text }) => text.replace(SOFT, ``));

it(`reads the top of a file, blank lines and a last empty one included, and no further than a pane shows`, () => {
    expect(wordsOf(`a\r\n\n  b\n`)).toEqual([`a`, ``, `  b`, ``]);
    expect(wordsOf(``)).toEqual([``]);
    expect(wordsOf(`x\n`.repeat(5_000)).length).toBeLessThan(200);
    expect(wordsOf(`x`.repeat(1_000_000))[0]!.length).toBeLessThan(10_000);
});

it(`says how far in a line starts, tabs to their stops, and nothing for a blank one`, () => {
    expect(firstLinesOf(`    four\n\tone tab\n  \tstop\nflush\n   `).map(({ indent }) => indent)).toEqual([4, 4, 4, 0, 0]);
});

it(`offers a break where the editor wraps code: after a closing mark, before an opening one`, () => {
    const pieces = (code: string): readonly string[] => firstLinesOf(code)[0]!.text.split(SOFT);
    expect(pieces(`api.post("/checkout/session")`)).toEqual([`api.`, `post`, `("/`, `checkout/`, `session")`]);
    expect(pieces(`plain words here`)).toEqual([`plain words here`]);
    expect(pieces(`done();`)).toEqual([`done`, `();`]);
});

it(`counts the digits of the last line's number`, () => {
    expect([``, `a\n`.repeat(8), `a\n`.repeat(9), `a\n`.repeat(99)].map(digitsOf)).toEqual([1, 1, 2, 3]);
});
