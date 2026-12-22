// WHERE WORDS STAND IN WHAT IS DRAWN: every place a few typed words occur in the text under some elements, as the ranges a
// highlight paints. Read off the page rather than the messages' markdown, so what is found is what the reader sees: words
// that run through bold or a link are one phrase, a link's address and a table's bars are no words, and a match never runs
// from one paragraph into the next. Case and accents do not matter ("zolty" finds "Żółty").

export interface FoundWords extends StaticRangeInit {
    /** Which of the elements searched it is in. */
    readonly root: Element;
}

const SPACES = /\s/gu;
const PLAIN = /^[\u0000-\u007f]*$/u;
// Letters Unicode does not take apart into a base and a mark.
const WHOLE_LETTERS: Readonly<Record<string, string>> = { ł: `l`, ø: `o`, đ: `d`, ß: `ss`, æ: `ae`, œ: `oe` };

const foldLetter = (letter: string): string => {
    const base = letter.normalize(`NFKD`).replace(/\p{M}/gu, ``).toLowerCase();
    return WHOLE_LETTERS[base] ?? base;
};

interface Folded {
    readonly text: string;
    /** For each folded character, where its letter begins in the words as written; one more for their end. None when the two run alike. */
    readonly from?: readonly number[];
}

const fold = (written: string): Folded => {
    if (PLAIN.test(written)) {
        return { text: written.toLowerCase().replace(SPACES, ` `) };
    }
    let text = ``;
    const from: number[] = [];
    let at = 0;
    for (const letter of written) {
        const folded = foldLetter(letter).replace(SPACES, ` `);
        for (let each = 0; each < folded.length; each += 1) {
            from.push(at);
        }
        text += folded;
        at += letter.length;
    }
    from.push(at);
    return { text, from };
};

// What starts a line of its own: words on two sides of its edge are not one phrase.
const LINES = `p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, div, figure, button, dt, dd, summary`;
// Drawn, but not words: a glyph's own title, a figure's source.
const UNREAD = `svg, style, script, [aria-hidden="true"]`;
const BREAK = `\n`;

interface Piece {
    readonly node: Text;
    /** Where its folded words begin in the root's. */
    readonly start: number;
    readonly folded: Folded;
}

const piecesOf = (root: Element): { readonly text: string; readonly pieces: readonly Piece[] } => {
    const pieces: Piece[] = [];
    let text = ``;
    let line: Element | null | undefined;
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (node) =>
        node instanceof Element && node.matches(UNREAD) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (!(node instanceof Text)) {
            text += node instanceof Element && node.tagName === `BR` ? BREAK : ``;
            continue;
        }
        const within = node.parentElement?.closest(LINES);
        if (line !== undefined && within !== line) {
            text += BREAK;
        }
        line = within ?? null;
        const folded = fold(node.data);
        pieces.push({ node, start: text.length, folded });
        text += folded.text;
    }
    return { text, pieces };
};

// The place in the page a folded offset is at: the start of the letter there, or, for a match's end, the end of the one before.
const placeOf = (pieces: readonly Piece[], offset: number, end: boolean): { readonly node: Text; readonly at: number } | undefined => {
    const piece = pieces.findLast(({ start }) => (end ? start < offset : start <= offset));
    if (piece === undefined) {
        return undefined;
    }
    const { text, from } = piece.folded;
    let inside = Math.min(offset - piece.start, text.length);
    // An end inside a letter that folded to two ("ß") takes the whole letter in.
    while (end && inside < text.length && from !== undefined && from[inside] === from[inside - 1]) {
        inside += 1;
    }
    return { node: piece.node, at: from?.[inside] ?? inside };
};

/** Every place `words` occur under `roots`, in the order they are read; none for no words. */
export const foundWords = (roots: Iterable<Element>, words: string): FoundWords[] => {
    const wanted = fold(words.trim()).text.replace(/ +/gu, ` `);
    if (wanted === ``) {
        return [];
    }
    const found: FoundWords[] = [];
    for (const root of roots) {
        // Most of a long conversation holds no match, which its text says before any of it is mapped.
        const { text, pieces } = piecesOf(root);
        for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + wanted.length)) {
            const start = placeOf(pieces, at, false);
            const end = placeOf(pieces, at + wanted.length, true);
            if (start !== undefined && end !== undefined) {
                found.push({ root, startContainer: start.node, startOffset: start.at, endContainer: end.node, endOffset: end.at });
            }
        }
    }
    return found;
};
