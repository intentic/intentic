import { isWithinLeft, type Line, markOf, piecesOf, type Told } from "./lines.js";
import { read, written } from "./marks.js";
import { Placed } from "./placing.js";

// SOMETHING OF THE PAGE TO TRANSLATE BY ITSELF: a line of it, or what an element says of itself in an attribute.

export interface Words {
    readonly text: string;
    /** There are marks in it for what stands among the words (marks.ts). */
    readonly marked: boolean;
}

export interface Part {
    /** What it is seen by. */
    readonly near: Element;
    readonly words: Words;
    readonly isPlaced: boolean;
    /** Every node of the page that is of it. */
    nodes(): Iterable<Node>;
    place(made: string): void;
    undo(): void;
}

/** An address, a name for one, or a file: a single word that is no language's. */
const NO_WORDS = /^\s*(?:[@#]\S+|\S*(?:[@/\\_]|\.\p{Ll})\S*)\s*$/u;
/** Longer than that it is a book in one piece, or no text at all. */
const LONGEST = 12_000;

const hasWords = (text: string): boolean => /\p{L}\p{L}|\p{Lo}/u.test(text) && !NO_WORDS.test(text) && text.length <= LONGEST;

/** The element the box round it is one of: a row of a list to pick from has none. */
const seenBy = (box: Line[`box`]): Element => {
    let element = box instanceof ShadowRoot ? box.host : (box.closest(`select`) ?? box);
    while (element.parentElement !== null && getComputedStyle(element).display === `contents`) {
        element = element.parentElement;
    }
    return element;
};

export class LinePart implements Part {
    readonly near: Element;
    readonly words: Words;
    private readonly round: readonly [string, string];
    private readonly elements: readonly Element[];
    private placed: Placed | undefined;

    constructor(
        readonly line: Line,
        private readonly told: Told,
    ) {
        const { pieces, elements } = piecesOf(line, told);
        const marked = elements.length > 0;
        const whole = marked ? written(pieces, (of) => markOf(elements[of]!, told)) : pieces.join(``);
        const text = whole.trim();
        const at = whole.indexOf(text);
        // What stands round the words is the page's own, and stays.
        this.round = [whole.slice(0, at), whole.slice(at + text.length)];
        this.words = { text, marked };
        this.elements = elements;
        this.near = seenBy(line.box);
    }

    static of(line: Line, told: Told): LinePart | undefined {
        const isThere = line.nodes.every((node) => node.parentNode === line.box);
        const words = line.nodes.map((node) => (node.nodeType === Node.COMMENT_NODE ? `` : (node.textContent ?? ``))).join(``);
        return isThere && hasWords(words) ? new LinePart(line, told) : undefined;
    }

    get isPlaced(): boolean {
        return this.placed !== undefined;
    }

    *nodes(): Generator<Node> {
        yield* this.line.nodes;
        for (const element of this.elements) {
            yield element;
            yield* element.childNodes;
        }
        yield* this.placed?.texts() ?? [];
    }

    place(made: string): void {
        const [before, after] = this.round;
        this.placed = new Placed(this.line, [before, ...(this.words.marked ? read(made) : [made]), after], this.elements, this.told);
    }

    undo(): void {
        this.placed?.undo();
        this.placed = undefined;
    }

    /** What stood in `node` before; nothing where what stands there is not from here. */
    wordsOf(node: Text): string | undefined {
        return this.placed?.wordsOf(node);
    }
}

const NAMES = [`placeholder`, `title`, `alt`, `aria-label`];
const PRESSED = `input:is([type="submit"], [type="button"], [type="reset"])`;
/** The attributes with words in them, and the elements that have any. */
export const SAID = [...NAMES, `value`];
export const SAYS = [...NAMES.map((name) => `[${name}]`), `${PRESSED}[value]`].join(`, `);

export class SaidPart implements Part {
    readonly words: Words;
    private is: string | undefined;

    constructor(
        readonly near: Element,
        readonly name: string,
        private readonly was: string,
    ) {
        this.words = { text: was.trim(), marked: false };
    }

    static all(element: Element): SaidPart[] {
        // What may not be translated in it may be what it holds, as a picture or a field does.
        const isLeft = isWithinLeft(element.matches(`img, input, textarea`) ? (element.parentElement ?? element) : element);
        return (isLeft ? [] : SAID).flatMap((name) => {
            const was = element.getAttribute(name) ?? ``;
            return hasWords(was) && (name !== `value` || element.matches(PRESSED)) ? [new SaidPart(element, name, was)] : [];
        });
    }

    get isPlaced(): boolean {
        return this.is !== undefined;
    }

    /** Whether the page has changed it since. */
    get isChanged(): boolean {
        return this.near.getAttribute(this.name) !== (this.is ?? this.was);
    }

    nodes(): Iterable<Node> {
        return [this.near];
    }

    place(made: string): void {
        this.is = made;
        this.near.setAttribute(this.name, made);
    }

    undo(): void {
        if (this.is !== undefined && !this.isChanged) {
            this.near.setAttribute(this.name, this.was);
        }
        this.is = undefined;
    }
}
