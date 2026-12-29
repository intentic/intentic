// A LINE OF THE PAGE AS WHAT TRANSLATES IT TAKES IT: its words, and round some of them a mark for each link, stress or
// picture among them, by number alone. It takes marks as HTML's, so that is what they are written as; what comes back is read
// here by hand and never by the browser, so nothing that is written in a page, or made of it, can become an element.

/** Words, or element number `of` with what is in it. */
export type Piece = string | { readonly of: number; readonly in: readonly Piece[] };

/** What a line's elements are written as: something round words, a break of the line, and what has no words. */
export type Mark = `i` | `br` | `img`;

const plain = (words: string): string => words.replaceAll(`&`, `&amp;`).replaceAll(`<`, `&lt;`).replaceAll(`>`, `&gt;`);

export const written = (pieces: readonly Piece[], mark: (of: number) => Mark): string =>
    pieces
        .map((piece) => {
            if (typeof piece === `string`) {
                return plain(piece);
            }
            const name = mark(piece.of);
            const opened = `<${name} x="${piece.of}">`;
            return name === `i` ? `${opened}${written(piece.in, mark)}</i>` : opened;
        })
        .join(``);

const PARTS = /<(?<name>i|br|img) x="?(?<of>\d+)"?\s*\/?>|(?<end><\/i>)|&(?<sign>amp|lt|gt|quot|apos|#39|nbsp);|[^<&]+|[<&]/gu;
const SIGNS: Readonly<Record<string, string>> = { amp: `&`, lt: `<`, gt: `>`, quot: `"`, apos: `'`, "#39": `'`, nbsp: `\u00A0` };

export const read = (text: string): Piece[] => {
    const all: Piece[] = [];
    let open: { readonly into: Piece[]; readonly of: number } = { into: all, of: -1 };
    const round: (typeof open)[] = [];
    const add = (words: string): void => {
        const { into } = open;
        const last = into.at(-1);
        if (typeof last === `string`) {
            into[into.length - 1] = last + words;
        } else {
            into.push(words);
        }
    };
    for (const { 0: part, groups } of text.matchAll(PARTS)) {
        const { name, of, end, sign } = groups ?? {};
        if (name !== undefined) {
            const into: Piece[] = [];
            open.into.push({ of: Number(of), in: into });
            if (name === `i`) {
                round.push(open);
                open = { into, of: Number(of) };
            }
        } else if (end === undefined) {
            add(sign === undefined ? part : (SIGNS[sign] ?? part));
        } else {
            open = round.pop() ?? open;
        }
    }
    return all;
};

export const wordsOf = (pieces: readonly Piece[]): string => pieces.map((piece) => (typeof piece === `string` ? piece : wordsOf(piece.in))).join(``);
