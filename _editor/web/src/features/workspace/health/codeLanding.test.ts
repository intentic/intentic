import type * as Monaco from "monaco-editor-core";
import { landingChange, type ImportSide } from "./codeLanding";

// A hunk as Monaco reports it; an end of 0 means that side wasn't touched, e.g. hunk(0, 0, 4, 4) is a pure
// insertion at line 4.
const hunk = (originalStart: number, originalEnd: number, modifiedStart: number, modifiedEnd: number): Monaco.editor.ILineChange => ({
    originalStartLineNumber: originalStart,
    originalEndLineNumber: originalEnd,
    modifiedStartLineNumber: modifiedStart,
    modifiedEndLineNumber: modifiedEnd,
    charChanges: undefined,
});

// A side whose imports are the lines that start with `import`; finding them in real source is the grammar walk's
// (code-read), not this module's.
const side = (...lines: readonly string[]): ImportSide => ({
    lines,
    imports: new Set(lines.flatMap((line, index) => (line.startsWith(`import`) ? [index + 1] : []))),
});

describe(`landing past the imports`, () => {
    const before = side(`import a`, `import b`, ``, `const x = 1;`, `const y = 2;`);
    const after = side(`import a, c`, `import b`, ``, `const x = 1;`, `const y = 3;`);

    it.each<[what: string, changes: Monaco.editor.ILineChange[], after: ImportSide, lands: number]>([
        [`passes over an import-only hunk`, [hunk(1, 1, 1, 1), hunk(5, 5, 5, 5)], after, 1],
        [`opens on the first change when every hunk is imports`, [hunk(1, 1, 1, 1), hunk(2, 2, 2, 2)], after, 0],
        [`stops on a hunk that changes an import and the code under it`, [hunk(2, 2, 2, 3)], side(`import a`, `import c`, `const x = 2;`), 0],
        [`counts a blank line pulled out with an import as part of it`, [hunk(2, 3, 1, 0), hunk(5, 5, 3, 3)], side(`import a`, `const x = 1;`, `const y = 3;`), 1],
        [`stops on blank-line churn`, [hunk(3, 3, 3, 0), hunk(5, 5, 4, 4)], after, 0],
        // Monaco reports the untouched side of an insertion at the very top as line 0.
        [`reads an insertion at the top of a file`, [hunk(0, 0, 1, 1), hunk(5, 5, 6, 6)], side(`import c`, ...before.lines), 1],
    ])(`%s`, (_, changes, grown, lands) => {
        expect(landingChange(`imports`, changes, before, grown)).toBe(changes[lands]);
    });
});

describe(`landing on the biggest change`, () => {
    const before = side(`import a`, `import b`, `import c`, `const x = 1;`, `const y = 2;`, ``, ``, ``, `const z = 3;`);
    const after = side(...before.lines.map((line) => (line === `` ? line : `${line} // new`)));

    it.each<[what: string, changes: Monaco.editor.ILineChange[], lands: number]>([
        [`skips a smaller earlier change`, [hunk(9, 9, 9, 9), hunk(4, 5, 4, 5)], 1],
        [`never lands on imports, however many changed`, [hunk(1, 3, 1, 3), hunk(9, 9, 9, 9)], 1],
        [`falls back to the first hunk when every change is an import`, [hunk(1, 1, 1, 1), hunk(2, 3, 2, 3)], 0],
        [`gives a tie to the earlier hunk`, [hunk(4, 4, 4, 4), hunk(9, 9, 9, 9)], 0],
        [`does not let blank lines pad a hunk`, [hunk(6, 9, 6, 9), hunk(4, 5, 4, 5)], 1],
    ])(`%s`, (_, changes, lands) => {
        expect(landingChange(`biggest`, changes, before, after)).toBe(changes[lands]);
    });
});

it(`lands on Monaco's own first change when asked for the top, and nowhere when nothing changed`, () => {
    const changes = [hunk(1, 1, 1, 1), hunk(2, 2, 2, 2)];
    expect(landingChange(`top`, changes, side(`import a`, `b`), side(`import c`, `d`))).toBe(changes[0]);
    expect([`top`, `imports`, `biggest`].map((open) => landingChange(open as `top`, [], side(), side()))).toEqual([undefined, undefined, undefined]);
});
