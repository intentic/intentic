import { isKept, type Line, markOf, type Told } from "./lines.js";
import { type Piece, wordsOf } from "./marks.js";

// A LINE'S WORDS IN ANOTHER LANGUAGE, IN THE PAGE. Every element there was is there still, the very same with all that
// listens to it: links and stress go to where their words went, among those beside them and no further. Only text is
// written, and only text can be added. All of it can be taken back.

type Parent = ParentNode & Node;

interface Before {
    readonly parent: Parent;
    /** As they stood there. */
    readonly own: readonly ChildNode[];
    readonly added: readonly Text[];
}

const isText = (node: Node | undefined): node is Text => node?.nodeType === Node.TEXT_NODE;
const isElement = (node: Node | undefined): node is Element => node?.nodeType === Node.ELEMENT_NODE;

/** Has `nodes` stand in `parent` in that order, with `end` after them. What stands right is not touched. */
const stand = (parent: Parent, nodes: readonly ChildNode[], end: ChildNode | null): void => {
    let next = end;
    for (const node of nodes.toReversed()) {
        if (node.parentNode !== parent || node.nextSibling !== next) {
            parent.insertBefore(node, next);
        }
        next = node;
    }
};

/** Something that has to stand apart from a word beside it, which in some languages nothing does. */
const NO_SPACES = `\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}`;
const BEGINS = new RegExp(`^(?![${NO_SPACES}])[\\p{L}\\p{N}]`, `u`);
const ENDS = new RegExp(`(?![${NO_SPACES}])[\\p{L}\\p{N}\\p{M},;:.!?%)]$`, `u`);
const WORD = new RegExp(`^(?:(?![${NO_SPACES}])[\\p{L}\\p{N}\\p{M}'’-])+`, `u`);

/**
 * What came with each element once: words that belong to one can end up in two places, and it is in the first. The words of
 * the second are plain ones there, unless they hold an element that is nowhere else, or are of one that keeps its own.
 */
const once = (pieces: readonly Piece[], keeps: (of: number) => boolean, seen = new Map<number, Piece[]>()): Piece[] => {
    const all: Piece[] = [];
    for (const piece of pieces) {
        if (typeof piece === `string`) {
            all.push(piece);
            continue;
        }
        const first = seen.get(piece.of);
        if (first === undefined) {
            const into: Piece[] = [];
            seen.set(piece.of, into);
            all.push({ of: piece.of, in: into });
            into.push(...once(piece.in, keeps, seen));
        } else if (piece.in.some((one) => typeof one !== `string` && !seen.has(one.of))) {
            first.push(` `, ...once(piece.in, keeps, seen));
        } else if (!keeps(piece.of)) {
            all.push(wordsOf(piece.in));
        }
    }
    return all;
};

const joined = (pieces: readonly Piece[]): Piece[] => {
    const all: Piece[] = [];
    for (const piece of pieces) {
        const last = all.at(-1);
        if (typeof piece === `string` && typeof last === `string`) {
            all[all.length - 1] = last + piece;
        } else if (piece !== ``) {
            all.push(piece);
        }
    }
    return all;
};

/**
 * How words stand beside the elements round them: what is not translated loses the space on one side of it on its way, and
 * what stood right at a word, as the number of a note does, gets one. Both are as they were in `own`.
 */
const sides = (own: readonly ChildNode[], isLeft: (element: Element) => boolean) => {
    const beside = (element: Element, by: -1 | 1): string => own[own.indexOf(element) + by]?.textContent ?? ``;
    return (words: string, last: Element | undefined, next: Element | undefined): string => {
        let all = words;
        if (next !== undefined && next.localName === `sup` && /\S$/u.test(beside(next, -1))) {
            all = all.trimEnd();
        } else if (next !== undefined && isLeft(next) && ENDS.test(all) && !/\S$/u.test(beside(next, -1))) {
            all += ` `;
        }
        const isApart = last !== undefined && isLeft(last) && BEGINS.test(all) && !BEGINS.test(beside(last, 1));
        return isApart ? ` ${all}` : all;
    };
};

export class Placed {
    private readonly was = new Map<Text, string>();
    private readonly is = new Map<Text, string>();
    private readonly before: Before[] = [];

    constructor(
        line: Line,
        pieces: readonly Piece[],
        private readonly elements: readonly Element[],
        private readonly told: Told,
    ) {
        this.fill(
            line.box,
            line.nodes,
            once(pieces, (of) => this.keeps(of)),
        );
    }

    /** What stood in `node` before, where the words in it now are the ones written here. */
    wordsOf(node: Text): string | undefined {
        return this.is.get(node) === node.data ? this.was.get(node) : undefined;
    }

    /** All that is written in here. */
    texts(): Iterable<Text> {
        return this.is.keys();
    }

    /** As it was, but for what the page itself has changed since. */
    undo(): void {
        for (const { parent, own, added } of this.before.toReversed()) {
            const standing = own.filter((node) => node.parentNode === parent);
            const last = [...standing, ...added].reduce<ChildNode | undefined>(
                (one, node) => (one === undefined || one.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING ? node : one),
                undefined,
            );
            const end = last?.nextSibling ?? null;
            for (const node of added) {
                node.remove();
            }
            // Where the page has put something of its own in between or taken some away, the order is the page's now.
            if (standing.length === own.length && last !== undefined) {
                stand(parent, own, end);
            }
        }
        for (const [node, words] of this.was) {
            if (this.wordsOf(node) !== undefined) {
                node.data = words;
            }
        }
    }

    /** It says what it said, whatever came with it. */
    private keeps(of: number): boolean {
        const element = this.elements[of];
        return element !== undefined && isKept(element, this.told);
    }

    /** The word an element came right before, with nothing in it, is its own: what translates loses it at times. */
    private mended(pieces: Piece[]): Piece[] {
        for (const [at, piece] of pieces.entries()) {
            const after = pieces[at + 1];
            const element = typeof piece === `string` ? undefined : this.elements[piece.of];
            if (
                typeof piece === `string` ||
                typeof after !== `string` ||
                element === undefined ||
                wordsOf(piece.in).trim() !== `` ||
                markOf(element, this.told) !== `i`
            ) {
                continue;
            }
            const own = this.keeps(piece.of) ? (element.textContent ?? ``).trim() : (WORD.exec(after)?.[0] ?? ``);
            if (own !== `` && after.startsWith(own)) {
                pieces[at] = { of: piece.of, in: [own] };
                pieces[at + 1] = after.slice(own.length);
            }
        }
        return pieces;
    }

    private write(node: Text, words: string): void {
        this.was.set(node, node.data);
        this.is.set(node, words);
        if (node.data !== words) {
            node.data = words;
        }
    }

    private fill(parent: Parent, own: readonly ChildNode[], pieces: readonly Piece[]): void {
        const line = this.mended(joined(pieces)).filter((piece) => typeof piece === `string` || this.elements[piece.of]?.parentNode === parent);
        const free = new Set(own.filter(isText));
        /** What each element stands after: the text there is the one to write in what follows it now. */
        const after = new Map<ChildNode | undefined, Text>();
        for (const [at, node] of own.entries()) {
            const last = own.slice(0, at).findLast(isElement);
            if (isText(node) && !after.has(last)) {
                after.set(last, node);
            }
        }
        const texts = new Map<number, Text>();
        const take = (at: number, node: Text | undefined): void => {
            if (node !== undefined && free.delete(node)) {
                texts.set(at, node);
            }
        };
        const elementAt = (at: number): Element | undefined => {
            const piece = line[at];
            return typeof piece === `object` ? this.elements[piece.of] : undefined;
        };
        for (const [at, piece] of line.entries()) {
            if (typeof piece === `string`) {
                take(at, after.get(elementAt(at - 1)));
            }
        }
        const beside = sides(own, (element) => markOf(element, this.told) === `img` || isKept(element, this.told));
        const added: Text[] = [];
        const standing: ChildNode[] = [];
        for (const [at, piece] of line.entries()) {
            if (typeof piece === `string`) {
                if (!texts.has(at)) {
                    take(at, free.values().next().value);
                }
                const node = texts.get(at) ?? added[added.push(new Text()) - 1]!;
                this.write(node, beside(piece, elementAt(at - 1), elementAt(at + 1)));
                standing.push(node);
                continue;
            }
            const element = this.elements[piece.of]!;
            standing.push(element);
            // One whose words went nowhere keeps the ones it had: better a link in the other language than none.
            if (!isKept(element, this.told) && wordsOf(piece.in).trim() !== ``) {
                this.fill(element, [...element.childNodes], piece.in);
            }
        }
        for (const node of free) {
            this.write(node, ``);
        }
        this.before.push({ parent, own, added });
        this.stand(parent, own, standing);
    }

    /** `standing` in its order, and whatever else there is of `own` still behind what it stood behind. */
    private stand(parent: Parent, own: readonly ChildNode[], standing: readonly ChildNode[]): void {
        const placed = new Set(standing);
        const behind = new Map<ChildNode | undefined, ChildNode[]>();
        let last: ChildNode | undefined;
        for (const node of own) {
            if (placed.has(node)) {
                last = node;
            } else {
                behind.set(last, [...(behind.get(last) ?? []), node]);
            }
        }
        const all = [undefined, ...standing].flatMap((node) => [...(node === undefined ? [] : [node]), ...(behind.get(node) ?? [])]);
        stand(parent, all, own.at(-1)?.nextSibling ?? null);
    }
}
