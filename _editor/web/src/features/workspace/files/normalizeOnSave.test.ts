import { normalizationEdits, type NormalizeEdit } from "./normalizeOnSave";

/* Save-time normalization exists for the agent: its exact-string edits fail on invisible whitespace, so every saved file must land in ONE canonical shape. */

// Apply Monaco-shaped 1-based line/column edits to plain text: the reference implementation the edits are
// checked against. Applied last-to-first so earlier ranges stay valid (the edits are emitted sorted ascending).
const apply = (text: string, edits: readonly NormalizeEdit[]): string => {
    const lines = text.split(`\n`);
    const offset = (line: number, column: number): number => lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0) + column - 1;
    let result = text;
    for (const edit of edits.toReversed()) {
        result = result.slice(0, offset(edit.startLine, edit.startColumn)) + edit.text + result.slice(offset(edit.endLine, edit.endColumn));
    }
    return result;
};

const normalize = (text: string, trimTrailingWhitespace = true): string => apply(text, normalizationEdits(text.split(`\n`), trimTrailingWhitespace));

it.each([
    [`strips trailing whitespace from every line`, `const a = 1;  \n\tconst b = 2;\t\n`, `const a = 1;\n\tconst b = 2;\n`],
    [`adds the missing final newline`, `const a = 1;`, `const a = 1;\n`],
    [`collapses trailing blank lines to one newline`, `done  \n  \n\t\n`, `done\n`],
    [`empties a whitespace-only document`, `  \n\t\n`, ``],
    [`keeps interior blank lines`, `a\n\nb\n`, `a\n\nb\n`],
])(`%s`, (_, text, saved) => {
    expect(normalize(text)).toBe(saved);
    // What is already canonical is not edited, or every save would add an undo step.
    expect(normalizationEdits(saved.split(`\n`), true)).toEqual([]);
});

it(`keeps markdown's trailing spaces, a hard line break, while still fixing the tail`, () => {
    expect(normalize(`line one  \nline two  \n\n\n`, false)).toBe(`line one  \nline two  \n`);
});
