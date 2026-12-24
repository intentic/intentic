import "@intentic/testing/dom";
import type { LineJump } from "../../../../models/workspace/tabs/workspaceTabs";
import { owedJump, restingTop, spendJump, spotOf, untilReaderMoves } from "../landing";

const spotIn = (text: string, jump: Pick<LineJump, `line` | `match`>) => {
    const lines = text.split(`\n`);
    return spotOf(jump, lines.length, (at) => lines[at - 1] ?? ``);
};
const hit = (text: string, words: string) => ({ text, spans: [{ start: text.indexOf(words), end: text.indexOf(words) + words.length }] });

describe(`where a search hit stands in the file as it is now`, () => {
    it(`is its words on its line`, () => {
        expect(spotIn(`one\n  const a = b;\ntwo`, { line: 2, match: hit(`  const a = b;`, `a =`) })).toEqual({ line: 2, start: 8, end: 11 });
    });

    // The sandbox sends a long line as 200 characters around the match, so its offsets are not the file's columns.
    it(`is found in a long line from the part of it that was sent`, () => {
        const line = `${`x,`.repeat(3000)}needle${`,y`.repeat(3000)}`;
        const sent = line.slice(5960, 6160);
        expect(spotIn(`first\n${line}`, { line: 2, match: hit(sent, `needle`) })).toEqual({ line: 2, start: 6000, end: 6006 });
    });

    it(`follows a line that moved since the search, to the nearest one holding its text`, () => {
        const file = [`run();`, ...Array.from({ length: 20 }, (_, at) => `line ${at}`), `run();`].join(`\n`);
        expect(spotIn(file, { line: 18, match: hit(`run();`, `run`) })).toEqual({ line: 22, start: 0, end: 3 });
    });

    it(`stays on the asked line when its text is gone, inside the file whatever was asked`, () => {
        expect(spotIn(`a\nb needle\nc`, { line: 2, match: hit(`old needle line`, `needle`) })).toEqual({ line: 2, start: 2, end: 8 });
        expect(spotIn(`a\nb\nc`, { line: 90, match: hit(`gone`, `gone`) })).toEqual({ line: 3, start: 0, end: 0 });
        expect(spotIn(`a\nb\nc`, { line: 2 })).toEqual({ line: 2, start: 0, end: 0 });
    });
});

it(`moves the page only for a row out of sight or against an edge, and then to the middle`, () => {
    const at = (top: number) => restingTop({ top, height: 20 }, { top: 1000, height: 600 }, 60);
    expect([at(1060), at(1300), at(1520)]).toEqual([undefined, undefined, undefined]);
    expect([at(1010), at(1590), at(5000)]).toEqual([720, 1300, 4710]);
    expect(at(40)).toBe(0);
});

it(`lets go on the reader's first own move, once, and owes a spent jump to nobody`, () => {
    const surface = document.createElement(`div`);
    const moved = jest.fn();
    untilReaderMoves(surface, moved);
    surface.dispatchEvent(new Event(`scroll`));
    expect(moved).not.toHaveBeenCalled();
    surface.dispatchEvent(new Event(`wheel`));
    surface.dispatchEvent(new Event(`keydown`));
    expect(moved).toHaveBeenCalledTimes(1);

    const jump: LineJump = { line: 4, seq: 1 };
    expect(owedJump(jump)).toBe(jump);
    spendJump(jump);
    expect([owedJump(jump), owedJump({ ...jump })?.line]).toEqual([undefined, 4]);
});
