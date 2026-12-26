// The top of a file as rows of plain text, for the pane that shows it before its editor stands (FirstLines.vue).

export interface FirstLine {
    /** Its words, with a break of no width wherever the editor may wrap a line and a page of itself would not. */
    readonly text: string;
    /** Columns its text starts in, a tab to the next stop of `TAB`: where the rows a long line wraps to start as well. */
    readonly indent: number;
}

/** What the editor takes a tab for until it has read the file's own habit. */
export const TAB = 4;
// More rows than any pane is tall, and of a line more than any pane shows: a minified file is one line of a megabyte.
const ROWS = 80;
const LINE_CHARS = 1_000;

/** How many digits the file's last line number has, as the editor sizes its gutter. */
export const digitsOf = (code: string): number => {
    let lines = 1;
    for (let at = code.indexOf(`\n`); at !== -1; at = code.indexOf(`\n`, at + 1)) {
        lines += 1;
    }
    return String(lines).length;
};

const indentOf = (line: string): number => {
    let columns = 0;
    for (const char of line) {
        if (char === ` `) {
            columns += 1;
        } else if (char === `\t`) {
            columns += TAB - (columns % TAB);
        } else {
            return columns;
        }
    }
    return 0;
};

// The editor's own rule for a line that has to wrap (Monaco's wordWrapBreakAfterCharacters and …BeforeCharacters, less
// those of other scripts): after a closing mark that no other follows, and before an opening one. A page left to itself
// wraps code at its spaces alone, and rows below a long line would sit a line lower than the editor puts them.
const BREAK = `\u200B`;
const AFTER = /([})\]?|/&.,;])(?![})\]?|/&.,;\s]|$)/g;
const BEFORE = /([^([{+\s\u200B])(?=[([{+])/g;
const breakable = (text: string): string => text.replace(AFTER, `$1${BREAK}`).replace(BEFORE, `$1${BREAK}`);

/** The file's first rows, as many as a pane can show. Reads no further into the file than those. */
export const firstLinesOf = (code: string): readonly FirstLine[] => {
    const lines: FirstLine[] = [];
    let at = 0;
    while (lines.length < ROWS && at <= code.length) {
        const end = code.indexOf(`\n`, at);
        const stop = end === -1 ? code.length : end;
        const text = code.slice(at, Math.min(stop, at + LINE_CHARS)).replace(/\r$/, ``);
        lines.push({ text: breakable(text), indent: indentOf(text) });
        at = stop + 1;
    }
    return lines;
};
