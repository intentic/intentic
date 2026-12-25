import { type CSSProperties, type FunctionalComponent, h, type StyleValue, type VNode, type VNodeChild } from "vue";
import {
    type ImprintBlock,
    type ImprintElement,
    type ImprintNode,
    type ImprintText,
    isImprintBlock,
    isImprintSheet,
    isImprintText,
    type SkeletonImprint,
} from "./imprintModel.js";

// Draws an imprint (skeletonImprint.ts) back as elements: kept elements with everything a stylesheet saw of them, so the
// ghost lays out, wraps and themes as the content does now; text as one `.skeleton` bar per line it filled; pictures,
// fields and buttons as `.skeleton-block`s of the size they were, placed by their own classes and with their paint taken
// off in CSS. The root carries `.skeleton-snapshot`, which makes the whole thing inert to the pointer and to selection,
// and still: nothing in it plays an entrance.

type Table = readonly string[];

/** What a ghost element is drawn with: its own class, style and styled attributes, and a cell's span. */
interface GhostAttributes {
    class?: (string | undefined)[];
    style?: StyleValue;
    colspan?: number;
    rowspan?: number;
    tabindex?: number;
    type?: `button`;
    role?: `status`;
    open?: ``;
    disabled?: ``;
    hidden?: ``;
    inert?: ``;
    dir?: string;
    "aria-hidden"?: `true`;
    "aria-busy"?: `true`;
    "aria-label"?: string;
    onVnodeMounted?: (vnode: VNode) => void;
    [styled: `data-${string}` | `aria-${string}`]: string | undefined;
}

const px = (value: number): string => `${value}px`;

// WHAT ONLY THE GHOST DRAWS HAS A TAG OF ITS OWN. Words are no element to a stylesheet and a picture is no `span`, so a
// page's rule on the `span`s inside something (`.dm-head span { display: block }`, `[&>span]:hidden`) must find neither: a
// bar drawn as one was restyled by the rule meant for the caption it stood for, and stretched across its card (2026-12-23).
const LINES = `skeleton-lines`;
const BAR = `skeleton-bar`;
const PART = `skeleton-part`;

// A bar on its line, its middle at half the capitals' height as a glyph's is (utilities.css, THE ICON'S BOX): where a
// line of words looks to be. `vertical-align: middle` is half the small letters', 2px under it, so every bar sat low
// beside its icon, by more the bigger the type. The class stays for a browser without `cap`.
// As wide as its line was, and as narrow as its longest word: a grid of one track is the one empty box with both, and a
// row under pressure gives way around it exactly as it did around the words. A bar of a plain width could not be pressed
// at all, and the rule that then let every box in a ghost be pressed to nothing moved the rest of the row.
const barOf = (width: number, height: number, narrowest = width, indent = 0): VNode =>
    h(BAR, {
        class: `skeleton inline-grid align-middle`,
        style: {
            ...(indent === 0 ? {} : { marginInlineStart: px(indent) }),
            gridTemplateColumns: `minmax(${px(Math.min(narrowest, width))}, ${px(width)})`,
            height: px(height),
            verticalAlign: `calc((1cap - ${px(height)}) / 2)`,
        },
    });

// A line of text, or several, in a wrapper so the line keeps its parent's line-height (in a flex row a bare bar would be
// a flex item only as tall as itself), with a break between lines so each bar is one line long.
const textOf = (node: ImprintText, hidden = false): VNode => {
    const bars = node.w.map((width, index) => barOf(width, node.h, node.m, node.d?.[index]));
    const [first, ...rest] = bars;
    // Words that wrapped fill the box that made them wrap, not only their longest line: the first line stands in a box as
    // wide as the whole run would be, given the room, the bar in it as long as that line.
    const opening =
        node.f === undefined || first === undefined
            ? first
            : h(
                  PART,
                  { class: `inline-grid max-w-full align-baseline`, style: { gridTemplateColumns: `minmax(${px(node.m ?? 0)}, ${px(node.f)})` } },
                  [h(PART, { class: `block` }, [first])],
              );
    return h(LINES, hidden ? { "aria-hidden": `true` } : null, [opening, ...rest.flatMap((bar) => [h(`br`), bar])]);
};

const isStyled = (name: string | undefined): name is `data-${string}` | `aria-${string}` | `dir` =>
    name !== undefined && (name.startsWith(`data-`) || name.startsWith(`aria-`) || name === `dir`);

// What was kept of how the page placed the thing: its classes, its inline style, the attributes a sheet selects on.
const placed = (node: ImprintElement | ImprintBlock, table: Table): GhostAttributes => {
    const attributes: GhostAttributes = {};
    if (node.c !== undefined) {
        attributes.class = [table[node.c]];
    }
    if (node.s !== undefined) {
        attributes.style = table[node.s];
    }
    const pairs = node.a ?? [];
    for (let at = 0; at < pairs.length; at += 2) {
        const name = table[pairs[at] ?? -1];
        if (isStyled(name)) {
            attributes[name] = table[pairs[at + 1] ?? -1] ?? ``;
        }
    }
    return attributes;
};

// A size its own classes state is left to them, so a field that fills its row fills it at another width too; every other
// block was as wide as what it held, which it no longer holds. Only a class that applies at every width counts.
const statesWidth = (classes: string): boolean => /(?:^|\s)(?:w|size)-(?!auto\b|fit\b|min\b|max\b|screen\b)\S/.test(classes);
const statesHeight = (classes: string): boolean => /(?:^|\s)(?:h|size)-(?!auto\b|fit\b|min\b|max\b|full\b)\S/.test(classes);

// Holds a line of the block's own type and draws nothing: a row of mixed things lines them up by the words in them, and
// an empty box offers its bottom edge instead.
const BASELINE = `\u200B`;

const sizedAs = (node: ImprintBlock, table: Table): CSSProperties => {
    const [width, height] = node.b;
    const classes = table[node.c ?? -1] ?? ``;
    const inline = table[node.s ?? -1] ?? ``;
    // A share of its parent (a meter's fill, a chart's bar) is left as its share, and to give way as it did.
    const wide = /(?:^|;)\s*width:[^;]*%/.test(inline);
    const tall = /(?:^|;)\s*height:[^;]*%/.test(inline);
    // Only what is stated: a property named here and left undefined would clear the inline style's own.
    return {
        ...(wide || statesWidth(classes) ? {} : { width: px(width) }),
        ...(tall || statesHeight(classes) ? {} : { height: px(height) }),
        ...(node.n !== 1 || wide || tall ? { flexShrink: 1 } : { minInlineSize: `min(${px(width)}, 100%)`, flexShrink: 0 }),
        ...(node.r === undefined || node.l !== undefined ? {} : { borderRadius: table[node.r] }),
        ...(node.y === 1 ? { flexGrow: 0 } : {}),
        // No wider than its box, unless its own style says how wide it is: a tab's underline runs on past a squeezed strip.
        maxInlineSize: /(?:^|;)\s*width:/.test(inline) ? `none` : `100%`,
    };
};

// What of a block is painted: a field without a frame its line alone, a thing not to be seen nothing, any other all of it.
const paintOf = (node: ImprintBlock): string | undefined => {
    if (node.l !== undefined) {
        return `skeleton-field`;
    }
    return node.g === 1 ? undefined : `skeleton`;
};

// A dot where its drawing had one. It takes no room, so the next is placed from the same corner.
const dotOf = ([left, top, side]: readonly [number, number, number]): VNode =>
    h(BAR, {
        class: `skeleton relative block rounded-full`,
        style: { left: px(left), top: px(top), width: px(side), height: px(side), marginBottom: px(-side) },
    });

const insideOf = (node: ImprintBlock): string | VNode[] | undefined => {
    if (node.l !== undefined) {
        return [barOf(...node.l)];
    }
    return node.u?.map(dotOf) ?? (node.t === 1 ? BASELINE : undefined);
};

const blockOf = (node: ImprintBlock, table: Table, inert = false): VNode => {
    const attributes = placed(node, table);
    return h(
        node.e ?? PART,
        {
            ...attributes,
            ...unfocused(node.e),
            ...(inert ? { inert: ``, "aria-hidden": `true` } : {}),
            class: [`skeleton-block`, node.i === 1 ? `skeleton-block-inline` : undefined, paintOf(node), ...(attributes.class ?? [])],
            style: [attributes.style, sizedAs(node, table)],
        },
        insideOf(node),
    );
};

// Out of the tab order, as the whole ghost is.
const UNFOCUSED = new Set([`button`, `summary`]);
const unfocused = (tag: string | undefined): GhostAttributes =>
    tag === undefined || !UNFOCUSED.has(tag) ? {} : tag === `button` ? { tabindex: -1, type: `button` } : { tabindex: -1 };

// Where its content was scrolled to, which no attribute says: only a drawn element can be put there.
const scrolledAs = (node: ImprintElement, element: unknown): void => {
    if (!(element instanceof Element)) {
        return;
    }
    if (node.p !== undefined) {
        element.scrollLeft = node.p;
    }
    if (node.z !== undefined) {
        element.scrollTop = element.scrollHeight;
    }
};

const elementOf = (node: ImprintElement, table: Table, root: GhostAttributes = {}, hideChildren = false): VNode => {
    const attributes: GhostAttributes = { ...placed(node, table), ...unfocused(node.e), ...root };
    attributes.class = [
        ...(node.c === undefined ? [] : [table[node.c]]),
        node.q === 1 ? `skeleton-run` : undefined,
        node.v === 1 ? `skeleton-quiet` : undefined,
        ...(root.class ?? []),
    ];
    if (node.x !== undefined) {
        [attributes.colspan, attributes.rowspan] = node.x;
    }
    if (node.o !== undefined) {
        attributes[node.o] = ``;
    }
    if (node.p !== undefined || node.z !== undefined) {
        attributes.onVnodeMounted = ({ el }) => scrolledAs(node, el);
    }
    return h(
        node.e,
        attributes,
        node.k?.map((child) => nodeOf(child, table, hideChildren)),
    );
};

const nodeOf = (node: ImprintNode, table: Table, inert = false): VNodeChild => {
    if (node === 0) {
        return ` `;
    }
    if (node === 1) {
        return h(PART, { hidden: `` });
    }
    if (isImprintText(node)) {
        return textOf(node, inert);
    }
    if (isImprintBlock(node)) {
        return blockOf(node, table, inert);
    }
    if (isImprintSheet(node)) {
        return h(`style`, table[node.css]);
    }
    return elementOf(node, table, inert ? { inert: ``, "aria-hidden": `true` } : {});
};

interface GhostProps {
    readonly imprint: SkeletonImprint;
    /** Announced while it shows; without one the ghost is hidden from assistive technology, as a decoration. */
    readonly label?: string | undefined;
}

const rootOf = (label: string | undefined): GhostAttributes => {
    const root: GhostAttributes = { class: [`skeleton-snapshot`], "data-skeleton-snapshot": `` };
    if (label === undefined) {
        root[`aria-hidden`] = `true`;
        root.inert = ``;
        return root;
    }
    root.role = `status`;
    root[`aria-busy`] = `true`;
    root[`aria-label`] = label;
    return root;
};

// A labeled ghost keeps `role="status"` on the root and marks its direct children inert + aria-hidden so remembered
// headings and controls stay out of the accessibility tree while loading.
export const SkeletonGhost: FunctionalComponent<GhostProps> = ({ imprint, label }) => elementOf(imprint.root, imprint.t, rootOf(label), label !== undefined);
SkeletonGhost.props = [`imprint`, `label`];
