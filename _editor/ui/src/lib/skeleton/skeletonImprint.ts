import { LEFT } from "../../motion/still.js";
import { BUDGET_MS, type Capture, intern, outsideBand, round, spent, type Traced } from "./imprintCapture.js";
import { BLOCK_TAGS, FIELD_TAGS, fieldLine, isChip, painted, saysSomething, tagOf, transformed, unseen } from "./imprintLook.js";
import {
    type ImprintBlock,
    type ImprintElement,
    IMPRINT_VERSION,
    type ImprintNode,
    type ImprintPlace,
    type ImprintSheet,
    isImprintSheet,
    type SkeletonImprint,
} from "./imprintModel.js";
import { laidOut, type Words, wordsOf } from "./imprintText.js";
import { styledAttributes } from "./styledAttributes.js";

// `@intentic/ui/skeleton-imprint` is this file: what an imprint is made of comes out with what takes one.
export { emptyImprint, IMPRINT_VERSION, type ImprintElement, type ImprintNode, type SkeletonImprint } from "./imprintModel.js";

// What a view looked like the last time it had something to show, kept so its next loading placeholder can be drawn
// in that exact form rather than a guessed one: the same elements with the same classes, each line of text a bar as wide
// as that line was, and each picture, field and button a block of its measured size. Taken from the live DOM
// (`takeImprint`), drawn by `<SkeletonSnapshot>` (skeletonGhost.ts). No words are kept: an imprint says how long a line
// was, never what it said.
//
// AN ELEMENT KEEPS EVERYTHING A STYLESHEET CAN SEE OF IT, and only its paint is taken off, in one place, by the ghost's
// own rules (utilities.css `.skeleton-block`). Its classes, its inline style, the attributes some rule selects on
// (styledAttributes.ts) and the siblings that were not displayed all decide where it stands. Until 2026-12-23 a block
// kept only the classes that read as placing it, and everything else about it was dropped as paint: a switch's invisible
// input, laid over it by its component's own rule, came back as a second pill under the first; a tab's underline, placed
// by its inline style, came back under the first tab; a list's rows, a line taller by a rule on `[data-row-title]`,
// came back 5px short each. Whatever a list of "what matters" leaves out is a placeholder that does not match, so there
// is no such list.

// What a skeleton can be seen in: two screens' height from the root's own top, or up from its foot for one that opens on
// its end (`from`). A long list keeps the rows a reader could scroll to before the data lands, not its thousandth. Never
// from where the reader has scrolled to: the next visit opens at the top, and a page left scrolled halfway down came
// back as its second half standing where its title goes.
const BAND_HEIGHT = 2;
// Out of the layout and clipped to nothing, for a screen reader alone (`sr-only`).
const UNSEEN_SIDE = 1;
// Blocks at most this wide hold their width in a tight row, as an icon or a small button does; a wider one, or a
// form field, may shrink as the element did.
const RIGID_WIDTH = 64;
// An SVG or a canvas larger than this on either side is a drawing (a graph's edges, a chart, a file's minimap), not an
// icon: a grey slab the size of a graph's edge layer would cover the nodes the rest of the ghost draws on it. So is a
// smaller one that is not a glyph's shape: a commit graph is one 56×28 drawing to a row, a line and a dot in each, and until 2026-12-23
// its rows came back as one grey column beside the subjects. Its dots are kept, being what is left of it without lines.
const DRAWING_SIDE = 64;
const GLYPH_RATIO = 1.5;
const DOT_SIDE = 16;
const MAX_DOTS = 3;
const METER_HEIGHT = 16;
const SKIPPED_TAGS = new Set([`link`, `meta`, `noscript`, `script`, `style`, `template`]);
// A sheet longer than this is a whole app's, and a look is kept on disk for every page.
const MAX_SHEET = 24_000;

// Inline declarations that would load something, or replay a transition into every later skeleton. A transform stays:
// it is where a graph's nodes and a virtual list's rows are placed, and a capture waits for movement to settle.
// A name the browser finds an element by, across a transition or for an anchor, stays the live element's alone.
const DROPPED_STYLE = /url\(|image-set\(|expression\(|@import|^\s*(?:transition|animation|will-change|view-transition|anchor-name)\b/i;

/** An inline style with anything that loads, or animates, taken out. */
export const sanitizeStyle = (style: string): string =>
    style
        .split(`;`)
        .map((declaration) => declaration.trim())
        .filter((declaration) => declaration !== `` && !DROPPED_STYLE.test(declaration))
        .join(`; `);

const IMPORTED = /@import[^;]*;?/gi;
const LOADED = /\burl\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|\bimage-set\([^)]*\)/gi;

// A `<style>` drawn inside the region goes when the region does, and its classes then name rules the page no longer has:
// the documentation map came back with its columns' names gone and its captions as slabs (2026-12-23). Any other undrawn
// tag is only the sibling it was.
const undrawnOf = (capture: Capture, element: Element): ImprintSheet | 1 => {
    const css = element.localName === `style` ? element.textContent.replace(IMPORTED, ``).replace(LOADED, `none`).trim() : ``;
    return css === `` || css.length > MAX_SHEET ? 1 : { css: intern(capture, css) };
};

// What a sheet may select the element by, besides its classes: only what one of the page's sheets does select on.
const attributesOf = (capture: Capture, element: Element): readonly number[] | undefined => {
    const kept: number[] = [];
    for (const { name, value } of element.attributes) {
        const tested = capture.styled.tested.get(name);
        if (tested === undefined && !name.startsWith(`data-v-`)) {
            continue;
        }
        // The value only where a rule asks for that very one: any other could be the reader's own words.
        kept.push(intern(capture, name), intern(capture, tested?.has(value) === true ? value : ``));
    }
    return kept.length === 0 ? undefined : kept;
};

// Everything a stylesheet can see of the element, on what is kept of it.
const place = (capture: Capture, element: Element, kept: ImprintPlace): void => {
    const classes = element.getAttribute(`class`)?.trim() ?? ``;
    if (classes !== ``) {
        kept.c = intern(capture, classes);
    }
    const inline = sanitizeStyle(element.getAttribute(`style`) ?? ``);
    if (inline !== ``) {
        kept.s = intern(capture, inline);
    }
    const attributes = attributesOf(capture, element);
    if (attributes !== undefined) {
        kept.a = attributes;
    }
};

// The size an element was laid out at, which its ghost is given: a transform of its own (a turned chevron, a drawing
// zoomed out) is among what its ghost keeps, and would be drawn a second time over a measure that had it already.
const sizeOf = (capture: Capture, element: Element, style: CSSStyleDeclaration, rect: DOMRect): readonly [number, number] => {
    if (transformed(style)) {
        const [width, height] = [Number.parseFloat(style.width), Number.parseFloat(style.height)];
        if (style.boxSizing === `border-box` && Number.isFinite(width) && Number.isFinite(height)) {
            return [round(width), round(height)];
        }
    }
    return [round(rect.width / capture.scale), round(rect.height / capture.scale)];
};

// A bar of filled shares, as wide as its card and no taller than a line (how full a disk is): a mark, not a drawing.
const isMeter = (element: Element, height: number): boolean =>
    height <= METER_HEIGHT && element.querySelector(`rect`) !== null && element.querySelector(`line, path, polyline`) === null;

const isDrawing = (element: Element, { width, height }: DOMRect): boolean =>
    (element.localName === `svg` || element.localName === `canvas`) &&
    !isMeter(element, height) &&
    (Math.max(width, height) > DRAWING_SIDE || Math.max(width, height) > Math.min(width, height) * GLYPH_RATIO);

const dotsOf = (capture: Capture, drawing: Element, { left, top, width, height }: DOMRect): ImprintBlock[`u`] => {
    if (Math.max(width, height) > DRAWING_SIDE) {
        return undefined;
    }
    const dots = [...drawing.querySelectorAll(`circle`)]
        .slice(0, MAX_DOTS)
        .map((dot) => dot.getBoundingClientRect())
        .filter((dot) => dot.width >= 1 && dot.width <= DOT_SIDE)
        .map((dot): readonly [number, number, number] => [
            round((dot.left - left) / capture.scale),
            round((dot.top - top) / capture.scale),
            round(dot.width / capture.scale),
        ]);
    return dots.length === 0 ? undefined : dots;
};

const blockOf = (capture: Capture, element: Element, style: CSSStyleDeclaration, rect: DOMRect): ImprintBlock => {
    const block: ImprintBlock = { b: sizeOf(capture, element, style, rect) };
    if (!BLOCK_TAGS.has(element.localName)) {
        block.e = tagOf(element, style);
        if (/\S/.test(element.textContent)) {
            block.t = 1;
        }
    }
    place(capture, element, block);
    if (style.borderRadius !== `` && style.borderRadius !== `0px`) {
        block.r = intern(capture, style.borderRadius);
    }
    if (style.display.startsWith(`inline`)) {
        block.i = 1;
    }
    if (Number(style.flexGrow) > 0 && style.flexBasis === `auto`) {
        block.y = 1;
    }
    if (rect.width <= RIGID_WIDTH && !FIELD_TAGS.has(element.localName)) {
        block.n = 1;
    }
    if (unseen(style)) {
        block.g = 1;
        return block;
    }
    if (isDrawing(element, rect)) {
        block.g = 1;
        const dots = dotsOf(capture, element, rect);
        if (dots !== undefined) {
            block.u = dots;
        }
        return block;
    }
    const line = FIELD_TAGS.has(element.localName) ? fieldLine(element, style, block.b[0]) : undefined;
    if (line !== undefined) {
        block.l = line;
    }
    return block;
};

const spansOf = (element: Element): readonly [number, number] | undefined => {
    if (!(element instanceof HTMLTableCellElement)) {
        return undefined;
    }
    return element.colSpan > 1 || element.rowSpan > 1 ? [element.colSpan, element.rowSpan] : undefined;
};

const stateOf = (element: Element): ImprintElement[`o`] => {
    if (element.localName === `details` && element.hasAttribute(`open`)) {
        return `open`;
    }
    return (element.localName === `button` || element.localName === `fieldset`) && element.hasAttribute(`disabled`) ? `disabled` : undefined;
};

// A transform scales everything measured inside the element; what is kept is what was laid out. What it is measured at
// has every transform above it in it too, so this is the whole scale and not one more factor of it.
const scaleOf = (capture: Capture, element: Element, style: CSSStyleDeclaration): number => {
    if (!(element instanceof HTMLElement) || !transformed(style) || element.offsetWidth === 0) {
        return capture.scale;
    }
    const scale = element.getBoundingClientRect().width / element.offsetWidth;
    return scale > 0 && (style.rotate === `` || style.rotate === `none`) ? scale : capture.scale;
};

const elementOf = (capture: Capture, element: Element, style: CSSStyleDeclaration): ImprintElement => {
    const kept: ImprintElement = { e: tagOf(element, style) };
    place(capture, element, kept);
    const spans = spansOf(element);
    if (spans !== undefined) {
        kept.x = spans;
    }
    const state = stateOf(element);
    if (state !== undefined) {
        kept.o = state;
    }
    if (style.display === `inline` && painted(style)) {
        kept.q = 1;
    } else if (saysSomething(style, element.getBoundingClientRect())) {
        kept.v = 1;
    }
    if (element.scrollLeft !== 0) {
        kept.p = Math.round(element.scrollLeft);
    }
    const { scrolled, scale } = capture;
    // What opens on its end is kept from where it stands: its rows above are out of sight on the next visit too.
    if (element.hasAttribute(`data-opens-at-end`)) {
        kept.z = 1;
    } else {
        capture.scrolled += element.scrollTop;
    }
    capture.scale = scaleOf(capture, element, style);
    const children = [...childrenOf(capture, element, style), ...heldByQuotes(capture, element)];
    capture.scrolled = scrolled;
    capture.scale = scale;
    if (children.length > 0) {
        kept.k = children;
    }
    return kept;
};

// Room held open by words a sheet draws out of an attribute: a file's tab keeps the width of its name in bold, unseen, so
// picking it moves nothing. A look keeps no words, and without their room each tab came back 2px short and the strip
// after it further off with every one (2026-12-23). Only a box of its own holds any; an inline one has no width to read.
const heldByQuotes = (capture: Capture, element: Element): ImprintBlock[] =>
    [...element.attributes].some(({ name }) => capture.styled.quoted.has(name))
        ? [`::before`, `::after`].flatMap((part) => {
              const { content, position, width } = getComputedStyle(element, part);
              const wide = round(Number.parseFloat(width));
              return content === `none` || position === `absolute` || !(wide > 0) ? [] : [{ b: [wide, 0] as const, g: 1 as const }];
          })
        : [];

/** On a placeholder still fading off its answer (../../components/feedback/placeholderMelt.ts): no part of any region's look. */
export const MELTS = `data-melts`;
// Nor is a view being left, still standing over the next (../../motion/still.ts).
const isOnItsWay = (element: Element): boolean => element.hasAttribute(MELTS) || element.hasAttribute(LEFT);

const childOf = (capture: Capture, element: Element): ImprintNode | undefined => {
    if (isOnItsWay(element)) {
        return undefined;
    }
    if (SKIPPED_TAGS.has(element.localName)) {
        return undrawnOf(capture, element);
    }
    capture.nodes += 1;
    const style = getComputedStyle(element);
    if (style.display === `none`) {
        return 1;
    }
    // A `display: contents` element has no box of its own to measure; its children do.
    if (style.display === `contents`) {
        return elementOf(capture, element, style);
    }
    const rect = element.getBoundingClientRect();
    if (outsideBand(capture, rect.top, rect.bottom)) {
        return undefined;
    }
    // Words for a screen reader alone take no room and draw nothing: as good as not displayed.
    if (style.position === `absolute` && rect.width <= UNSEEN_SIDE && rect.height <= UNSEEN_SIDE && style.overflowX !== `visible`) {
        return 1;
    }
    if (BLOCK_TAGS.has(element.localName) || isChip(element, style, sizeOf(capture, element, style, rect))) {
        return blockOf(capture, element, style, rect);
    }
    return elementOf(capture, element, style);
};

// What holds a box open from below the band: a tall row's icon, centred far down it, is as wide a column at the top. Kept
// as its space alone, the first such child for all of them.
const heldOpen = (capture: Capture, parent: Element): ImprintBlock | undefined => {
    for (const child of parent.children) {
        const style = getComputedStyle(child);
        const rect = child.getBoundingClientRect();
        if (style.display !== `none` && rect.width > 0 && !SKIPPED_TAGS.has(child.localName)) {
            return { ...blockOf(capture, child, style, rect), g: 1 };
        }
    }
    return undefined;
};

// What one of a parent's parts is kept as: nothing, an element, or a run of words with the spaces it came with.
const partOf = (capture: Capture, part: Element | Words, style: CSSStyleDeclaration): readonly ImprintNode[] => {
    if (!(part instanceof Element)) {
        return wordsOf(capture, part, style);
    }
    const kid = childOf(capture, part);
    if (typeof kid === `object` && !isImprintSheet(kid)) {
        capture.traced?.(kid, part);
    }
    return kid === undefined ? [] : [kid];
};

const childrenOf = (capture: Capture, parent: Element, style: CSSStyleDeclaration): ImprintNode[] => {
    const kids: ImprintNode[] = [];
    // Whitespace by itself, which may have been drawn as nothing; a space words came with was measured.
    let loose = false;
    for (const part of laidOut(parent)) {
        if (spent(capture)) {
            break;
        }
        const found = partOf(capture, part, style);
        const alone = found.length === 1 && found[0] === 0;
        // One space between things, never doubled, nor leading by itself: a collapsed run draws nothing more.
        if (alone && kids.length === 0) {
            continue;
        }
        kids.push(...(kids.at(-1) === 0 && found[0] === 0 ? found.slice(1) : found));
        loose = alone || (loose && found.length === 0);
    }
    if (loose) {
        kids.pop();
    }
    const holding = kids.length === 0 ? heldOpen(capture, parent) : undefined;
    return holding === undefined ? kids : [holding];
};

interface Box {
    readonly top: number;
    readonly height: number;
}

// The boxes of what lays out inside a boxless element: its children's, and through any child that is boxless too.
const boxesWithin = (element: Element): DOMRect[] =>
    [...element.children].flatMap((child) => (getComputedStyle(child).display === `contents` ? boxesWithin(child) : [child.getBoundingClientRect()]));

// Where the root sits. A `display: contents` root (a run of grid items wrapped only so they can be imprinted together,
// beside a live item that must stay live) has no box of its own; the boxes laid out inside it together stand in for
// it. Through every boxless layer, not only the first: <Await>'s root holds its answer in a second `contents` wrapper,
// and measuring that wrapper alone found no box, so no region drawn by <Await> was ever imprinted and every wait drew
// its generic fallback.
const boxOf = (root: Element, style: CSSStyleDeclaration): Box | undefined => {
    const rects = (style.display === `contents` ? boxesWithin(root) : [root.getBoundingClientRect()]).filter(
        (rect) => rect.width >= 1 && rect.height >= 1,
    );
    if (rects.length === 0) {
        return undefined;
    }
    const top = Math.min(...rects.map((rect) => rect.top));
    return { top, height: Math.max(...rects.map((rect) => rect.bottom)) - top };
};

export interface ImprintOptions {
    /** When it is taken (epoch ms); now by default. */
    readonly now?: number;
    /** How long the walk may run before it keeps what it has; `BUDGET_MS` by default. */
    readonly budgetMs?: number;
    /** Where a root taller than the band opens: at its top, or at its end as a transcript does. `top` by default. */
    readonly from?: `top` | `end`;
    readonly traced?: Traced | undefined;
}

/** What a walk of the page came back with: the imprint, and whether the clock cut it short. */
export interface TakenImprint {
    readonly imprint: SkeletonImprint;
    readonly cut: boolean;
}

/** Whether an imprint's element has anything in it to draw: a run of nothing but undisplayed things has not. */
const draws = (element: ImprintElement): boolean => element.k?.some((node) => typeof node === `object` && !isImprintSheet(node)) === true;

/**
 * The imprint of what `root` shows right now, or undefined when it shows nothing measurable (not laid out, zero-sized,
 * or the DOM has no layout at all, as under a test DOM). Synchronous and bounded (`MAX_NODES`, `BUDGET_MS`); call it
 * once the content has settled, from idle time.
 */
export const readImprint = (
    root: Element,
    { now = Date.now(), budgetMs = BUDGET_MS, from = `top`, traced }: ImprintOptions = {},
): TakenImprint | undefined => {
    if (!root.isConnected) {
        return undefined;
    }
    const style = getComputedStyle(root);
    const box = boxOf(root, style);
    if (box === undefined) {
        return undefined;
    }
    const band = (globalThis.innerHeight || box.height) * BAND_HEIGHT;
    const top = from === `end` ? Math.max(box.top, box.top + box.height - band) : box.top;
    // Read before the clock starts: the sheets are walked once, on the page's first capture, and never again.
    const styled = styledAttributes();
    const capture: Capture = {
        table: [],
        indices: new Map(),
        range: document.createRange(),
        top,
        bottom: top + band,
        deadline: performance.now() + budgetMs,
        styled,
        traced,
        nodes: 0,
        scrolled: 0,
        scale: 1,
        cut: false,
    };
    const imprinted = elementOf(capture, root, style);
    capture.range.detach();
    // A root holding nothing measurable would draw as an empty box, which says less than the hand-drawn fallback.
    if (!draws(imprinted)) {
        return undefined;
    }
    return { imprint: { v: IMPRINT_VERSION, at: now, t: capture.table, root: imprinted }, cut: capture.cut };
};

/** `readImprint`'s imprint alone, for a caller to whom one cut short is as good. */
export const takeImprint = (root: Element, options?: ImprintOptions): SkeletonImprint | undefined => readImprint(root, options)?.imprint;

/**
 * Whether `root` shows nothing at all: no words, and nothing inside but wrappers that lay out as their children
 * (`display: contents`) and show nothing either. Hidden content is not nothing: it is not on screen to be measured.
 */
export const rendersNothing = (root: Element): boolean =>
    [...root.childNodes].every((node) =>
        node instanceof Text ? !/\S/.test(node.data) : !(node instanceof Element) || (getComputedStyle(node).display === `contents` && rendersNothing(node)),
    );
