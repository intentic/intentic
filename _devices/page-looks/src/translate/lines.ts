import type { Mark, Piece } from "./marks.js";

// WHAT OF A PAGE IS TRANSLATED TOGETHER: a line, which is words side by side with what stands among them (links, stress,
// small pictures), as far as the block they are in goes. Code, what is typed, and what its site says is not to be translated
// stay as they are.

/** What stands among words, where the page's style leaves it there. */
const AMONG = new Set(
    `a abbr acronym b bdi bdo big cite data del dfn em font i ins label mark nobr q ruby rb rp rt s small span strike strong sub sup time tt u wbr br`.split(
        ` `,
    ),
);
/** The same, and stays as it is. */
const KEPT = new Set(`code kbd samp var img picture svg math`.split(` `));
const NEVER = new Set(
    `script style noscript template pre textarea canvas iframe object embed video audio input head meta link title base`.split(` `),
);
const NOT_TO_BE = `[translate="no" i], .notranslate, [contenteditable]:not([contenteditable="false" i])`;
const LEFT = `${[...KEPT, ...NEVER].join(`, `)}, ${NOT_TO_BE}`;

const LETTERS = /\p{L}\p{L}|\p{Lo}/u;

const isText = (node: Node): node is Text => node.nodeType === Node.TEXT_NODE;
const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;

/** `de` of `de-AT`. */
export const base = (language: string): string => language.toLowerCase().split(/[-_]/u)[0] ?? ``;

/** Which languages the page's own word of one is about, and so what parts of it are left: `from` where the page says so of itself. */
export interface Told {
    readonly to: string;
    readonly from: string | undefined;
}

const isStrange = (element: Element, { to, from }: Told): boolean => {
    const said = element.getAttribute(`lang`);
    if (said === null || said === `` || element === document.documentElement) {
        return false;
    }
    return base(said) === base(to) || (from !== undefined && base(said) !== base(from));
};

const isLeft = (element: Element, told: Told): boolean =>
    KEPT.has(element.localName) || NEVER.has(element.localName) || element.matches(NOT_TO_BE) || isStrange(element, told);

/** Whether something in the page is in a part of it that is left as it is. */
export const isWithinLeft = (element: Element): boolean => element.closest(LEFT) !== null;

const shownAs = (element: Element): string => getComputedStyle(element).display;

/** An element of the page's own making that is no more than a name round its words. */
const isOwn = (element: Element): boolean => element.localName.includes(`-`) && element.shadowRoot === null;

const isAmong = (element: Element, told: Told): boolean => {
    const { localName } = element;
    if (NEVER.has(localName) || !(AMONG.has(localName) || KEPT.has(localName) || isOwn(element) || element.matches(NOT_TO_BE))) {
        return false;
    }
    if (!/^(?:inline|contents|ruby|none|$)/u.test(shownAs(element))) {
        return false;
    }
    return isLeft(element, told) || [...element.children].every((child) => isAmong(child, told));
};

/** Words side by side in `box`, one after the other as the page has them, with what stands among them. */
export interface Line {
    readonly box: Element | ShadowRoot;
    readonly nodes: readonly ChildNode[];
}

/** Whether words go on from one of `nodes`, all of them elements, to the next: a space at the edge of one says so. */
const goesOn = (nodes: readonly ChildNode[]): boolean =>
    nodes.some((node, at) => {
        const next = nodes[at + 1];
        const [before, after] = [node.textContent ?? ``, next?.textContent ?? ``];
        return next !== undefined && LETTERS.test(before + after) && !isText(node) && !isText(next) && (/\s$/u.test(before) || /^\s/u.test(after));
    });

const isLine = (nodes: readonly ChildNode[]): boolean =>
    nodes.some((node) => isText(node) && LETTERS.test(node.data)) || goesOn(nodes.filter((node) => isText(node) || isElement(node)));

function* together(box: Line[`box`], nodes: readonly ChildNode[], told: Told): Generator<Line | undefined> {
    if (isLine(nodes)) {
        yield { box, nodes };
        return;
    }
    // Several things beside each other, a menu's links say: each is a line of its own.
    for (const node of nodes) {
        if (isElement(node) && !isLeft(node, told)) {
            yield* linesOf(node, told);
        }
    }
}

/** Every line in `box`, or with `own` those in it itself and in nothing it has. Nothing now and then, where there is none. */
export function* linesOf(box: Line[`box`], told: Told, own = false): Generator<Line | undefined> {
    yield undefined;
    if (isElement(box) && box.shadowRoot !== null && !own) {
        yield* linesOf(box.shadowRoot, told);
    }
    let nodes: ChildNode[] = [];
    for (const node of box.childNodes) {
        const isBreak = isElement(node) && (node.localName === `br` || !isAmong(node, told));
        if (!isBreak) {
            nodes.push(node);
            continue;
        }
        yield* together(box, nodes, told);
        nodes = [];
        if (!own && !isLeft(node, told)) {
            yield* linesOf(node, told);
        }
    }
    yield* together(box, nodes, told);
}

/** What `line` is made of, and its elements by the number each goes by there. */
export const piecesOf = (line: Line, told: Told): { readonly pieces: Piece[]; readonly elements: Element[] } => {
    const elements: Element[] = [];
    const isAsWritten = /^(?:pre|break-spaces)/u.test(getComputedStyle(isElement(line.box) ? line.box : line.box.host).whiteSpace);
    const of = (nodes: Iterable<ChildNode>): Piece[] => {
        const pieces: Piece[] = [];
        for (const node of nodes) {
            if (isText(node)) {
                pieces.push(isAsWritten ? node.data : node.data.replaceAll(/[ \t\n\r\f]+/gu, ` `));
            } else if (isElement(node)) {
                elements.push(node);
                const number = elements.length - 1;
                pieces.push({ of: number, in: isKept(node, told) ? kept(node) : of(node.childNodes) });
            }
        }
        return pieces;
    };
    return { pieces: of(line.nodes), elements };
};

/** The number of a note, or of a power: the sentence it stands in says it, and it stays. */
const isNumber = (element: Element): boolean => element.localName === `sup` && !LETTERS.test(element.textContent ?? ``);

/** Something among the words that is not to be changed. */
export const isKept = (element: Element, told: Told): boolean => isLeft(element, told) || isNumber(element) || shownAs(element) === `none`;

/** So much of a name reads as one, which a sentence is better made with than without. */
const NAME = 60;
/** Of code it has nothing: a sentence with a command in it comes back with half of that put into words. */
const kept = (element: Element): Piece[] => {
    const text = (element.textContent ?? ``).trim();
    return KEPT.has(element.localName) || text === `` || text.length > NAME ? [] : [text];
};

export const markOf = (element: Element, told: Told): Mark => {
    if (element.localName === `br`) {
        return `br`;
    }
    return element.childNodes.length === 0 || (isKept(element, told) && kept(element).length === 0) ? `img` : `i`;
};
