// A note's header (the lines between its `---` fences) kept apart from its words: the page shows and edits the words, and
// what it knows of the header it says beside them. Only `keep` is written here, on a line of its own; every other line of
// the header is the note's writer's, and comes back as it was.

// With the empty lines after it, so a page of the words does not open on one.
const HEADER = /^---\r?\n[\s\S]*?\r?\n---(?:(?:\r?\n)+|$)/u;
const KEEP_LINE = /^keep:.*(?:\r?\n|$)/mu;

export interface NoteParts {
    /** The header with its fences and the empty lines after it; empty for a note without one. */
    readonly header: string;
    readonly body: string;
}

export const noteParts = (text: string): NoteParts => {
    const header = HEADER.exec(text)?.[0] ?? ``;
    return { header, body: text.slice(header.length) };
};

/** The note with its owner's word that it stays (`keep: true`), or without it. */
export const withKeep = (text: string, keep: boolean): string => {
    const { header, body } = noteParts(text);
    if (header === ``) {
        return keep ? `---\nkeep: true\n---\n${text}` : text;
    }
    const bare = header.replace(KEEP_LINE, ``);
    if (!keep) {
        // A header that held nothing else goes with it.
        return `${/^---\r?\n---/u.test(bare) ? `` : bare}${body}`;
    }
    const newline = header.includes(`\r\n`) ? `\r\n` : `\n`;
    return `${bare.replace(/\r?\n---((?:\r?\n)*)$/u, `${newline}keep: true${newline}---$1`)}${body}`;
};
