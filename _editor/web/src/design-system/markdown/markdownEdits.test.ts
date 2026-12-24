import { continueList, indentLines, insertLink, newlineInCode, onListLine, outdentLines, toggleWrap } from "@intentic/ui/markdown";

// Formatting keys and Enter-on-a-list, as edits to markdown source. Each case is written the way it is pressed: `[` and
// `]` hold the selection, `|` is a caret, in the text before and after.

interface Edit {
    readonly text: string;
    readonly start: number;
    readonly end: number;
}

const pressed = (marked: string): Edit => {
    const caret = marked.indexOf(`|`);
    if (caret !== -1) {
        return { text: marked.replace(`|`, ``), start: caret, end: caret };
    }
    const [start, end] = [marked.indexOf(`⟦`), marked.indexOf(`⟧`) - 1];
    return { text: marked.replace(/[⟦⟧]/gu, ``), start, end };
};
const shown = ({ text, start, end }: Edit): string =>
    start === end ? `${text.slice(0, start)}|${text.slice(start)}` : `${text.slice(0, start)}⟦${text.slice(start, end)}⟧${text.slice(end)}`;
const press = (edit: (text: string, start: number, end: number) => Edit, marked: string): string => {
    const { text, start, end } = pressed(marked);
    return shown(edit(text, start, end));
};

test.each([
    // The words stay selected, so a second press takes the markers off again.
    [`**`, `make ⟦this bold⟧ please`, `make **⟦this bold⟧** please`],
    [`**`, `make **⟦this bold⟧** please`, `make ⟦this bold⟧ please`],
    [`**`, `make ⟦**this bold**⟧ please`, `make ⟦this bold⟧ please`],
    [`**`, `write here|`, `write here**|**`],
    // The neighbours are `**`, not `*`, so italics are added inside the bold rather than unwrapping it.
    [`*`, `a **⟦bold⟧** word`, `a ***⟦bold⟧*** word`],
])(`toggleWrap %s: %s → %s`, (marker, before, after) => {
    expect(press((text, start, end) => toggleWrap(text, start, end, marker), before)).toBe(after);
});

test(`insertLink puts the caret where the address goes, or where the words go when nothing was selected`, () => {
    expect(press(insertLink, `see ⟦the docs⟧ today`)).toBe(`see [the docs](|) today`);
    expect(press(insertLink, `start |`)).toBe(`start [|]()`);
});

test.each([
    [`the caret's line`, indentLines, `- one\n- |two\n- three`, `- one\n  - |two\n- three`],
    [`every line a selection touches`, indentLines, `- ⟦one\n- two⟧\n- three`, `  - ⟦one\n  - two⟧\n- three`],
    [`no blank line`, indentLines, `⟦- one\n\n- two⟧`, `⟦  - one\n\n  - two⟧`],
    [`back out`, outdentLines, `- one\n  - |two`, `- one\n- |two`],
    [`a step at a time`, outdentLines, `- one\n    - |two`, `- one\n  - |two`],
    [`a tab as one step`, outdentLines, `- one\n\t- |two`, `- one\n- |two`],
    [`nothing with no indentation to give back`, outdentLines, `- one\n- |two`, `- one\n- |two`],
] as const)(`indents %s`, (_what, edit, before, after) => {
    expect(press(edit, before)).toBe(after);
});

test(`onListLine knows where Tab means indentation, and leaves the key to move focus elsewhere`, () => {
    const text = `# Heading\n\n- a bullet\n1. numbered\n    - nested\n\nplain prose`;
    const listed = [`Heading`, `a bullet`, `numbered`, `nested`, `plain prose`].filter((word) => onListLine(text, text.indexOf(word)));
    expect(listed).toEqual([`a bullet`, `numbered`, `nested`]);
});

test.each([
    [`- first|`, `- first\n- |`, false],
    [`1. first\n2. second|`, `1. first\n2. second\n3. |`, false],
    [`3) third|`, `3) third\n4) |`, false],
    [`- top\n    - nested|`, `- top\n    - nested\n    - |`, false],
    [`- [x] done|`, `- [x] done\n- [ ] |`, false],
    [`# Criteria\n\n- two|\n\nprose`, `# Criteria\n\n- two\n- |\n\nprose`, false],
    // An empty item ends the list. Its newline goes with the marker: a blank line left inside is a loose list, not an end.
    [`- one\n- |`, `- one\n|`, true],
    [`- one\n- |\n- three`, `- one\n|- three`, true],
    [`- [ ] |`, `|`, true],
])(`continueList: %p → %p`, (before, after, ended) => {
    const { text, start } = pressed(before);
    const continued = continueList(text, start);
    expect(continued === undefined ? undefined : shown(continued.edit)).toBe(after);
    expect(continued?.ended).toBe(ended);
});

test.each([`Just some prose.|`, `- a |long item`])(`continueList leaves %p to the surface`, (before) => {
    const { text, start } = pressed(before);
    expect(continueList(text, start)).toBeUndefined();
});

test(`newlineInCode breaks the line once at its indentation, over a selection as typing would`, () => {
    expect(press(newlineInCode, `flowchart LR\n    a --> b|\nend`)).toBe(`flowchart LR\n    a --> b\n    |\nend`);
    expect(press(newlineInCode, `<p>\n  ⟦<b>x</b>⟧\n</p>`)).toBe(`<p>\n  \n  |\n</p>`);
});
