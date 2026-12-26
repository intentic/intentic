import { oneLine } from "@intentic/base/one-line";
import { spaced, whereabouts } from "./agentNames";

// WHAT THE LAYOUT DID THAT NOBODY MEANT, measured rather than looked for in a picture: what sticks out of the window with
// no way to scroll to it, words cut by a box's edge, and controls with no name. An ellipsis, a line clamp and a scroller
// are how the app says "there is more", so none of them is reported.

/** One fault, in words, with how far in pixels. */
export interface PageFacts {
    readonly outside: readonly string[];
    readonly cut: readonly string[];
    readonly unnamed: readonly string[];
}

const SLACK_PX = 2;
const LISTED = 6;
const CONTROLS = `button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="switch"], [role="tab"], [role="combobox"]`;

const CLIPS = new Set([`hidden`, `clip`]);
const SCROLLS = new Set([`auto`, `scroll`]);

// Hidden by any of the ways the app hides without unmounting: a zero box, visibility, opacity, a screen reader's text.
const seen = (element: Element): boolean =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    element.closest(`.sr-only, [aria-hidden="true"], [inert]`) === null;

const ancestors = function* (element: Element): Generator<{ readonly box: Element; readonly style: CSSStyleDeclaration }> {
    for (let at: Element | null = element; at !== null && at !== document.documentElement; at = at.parentElement) {
        const style = getComputedStyle(at);
        yield { box: at, style };
        if (style.position === `fixed`) {
            return;
        }
    }
};

// Whether some box around the element keeps its overflow on this axis to itself: scrolled to, or cut on purpose.
const held = (element: Element): boolean => {
    for (const { box, style } of ancestors(element)) {
        if (box !== element && (SCROLLS.has(style.overflowX) || CLIPS.has(style.overflowX))) {
            return true;
        }
    }
    return false;
};

const outsideOf = (): string[] => {
    const found: Element[] = [];
    const lines: string[] = [];
    for (const element of document.querySelectorAll(`body *`)) {
        const box = element.getBoundingClientRect();
        const by = Math.round(Math.max(box.right - innerWidth, -box.left));
        // Wholly outside is parked there (a drawer, a skip link); what sticks out is partly in view.
        const partly = box.width > 1 && box.height > 1 && box.right > 0 && box.left < innerWidth;
        if (by > SLACK_PX && partly && !found.some((outer) => outer.contains(element)) && seen(element) && !held(element)) {
            found.push(element);
            lines.push(`${whereabouts(element)} by ${String(by)}px`);
        }
    }
    return lines;
};

// The words directly inside an element, as the box they are drawn in.
const wordsOf = (element: Element): { readonly text: string; readonly box: DOMRect } | undefined => {
    const nodes = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && spaced(node.textContent) !== ``);
    const [first] = nodes;
    const last = nodes.at(-1);
    if (first === undefined || last === undefined) {
        return undefined;
    }
    const range = document.createRange();
    range.setStartBefore(first);
    range.setEndAfter(last);
    return { text: spaced(nodes.map((node) => node.textContent).join(` `)), box: range.getBoundingClientRect() };
};

// How far the words run past the nearest box that cuts them, on the axes no box scrolls first; 0 when nothing does.
const cutBy = (element: Element, words: DOMRect): number => {
    let sideways = true;
    let down = true;
    for (const { box, style } of ancestors(element)) {
        if (style.textOverflow === `ellipsis` || style.webkitLineClamp !== `none`) {
            return 0;
        }
        const edge = box.getBoundingClientRect();
        sideways &&= !SCROLLS.has(style.overflowX);
        down &&= !SCROLLS.has(style.overflowY);
        const across = sideways && CLIPS.has(style.overflowX) ? Math.max(words.right - edge.right, edge.left - words.left) : 0;
        const below = down && CLIPS.has(style.overflowY) ? Math.max(words.bottom - edge.bottom, edge.top - words.top) : 0;
        const inside = words.left < edge.right && words.right > edge.left && words.top < edge.bottom && words.bottom > edge.top;
        // Wholly past the edge is put away (a folded section, a slide off to the side), not cut.
        if ((across > SLACK_PX || below > SLACK_PX) && (CLIPS.has(style.overflowX) || CLIPS.has(style.overflowY))) {
            return inside ? Math.round(Math.max(across, below)) : 0;
        }
    }
    return 0;
};

const cutWords = (): string[] => {
    const lines: string[] = [];
    for (const element of document.querySelectorAll(`body *:not(script, style, option)`)) {
        const words = wordsOf(element);
        if (
            words !== undefined &&
            words.box.width > 1 &&
            words.box.height > 1 &&
            words.box.top < innerHeight &&
            words.box.bottom > 0 &&
            seen(element)
        ) {
            const by = cutBy(element, words.box);
            if (by > 0) {
                lines.push(`"${oneLine(words.text, 48)}" by ${String(by)}px`);
            }
        }
    }
    return lines;
};

const unnamedControls = (): string[] =>
    [...document.querySelectorAll(CONTROLS)]
        .filter((element) => element.getClientRects().length > 0 && seen(element) && !/"/u.test(whereabouts(element)))
        .map(whereabouts);

const listed = (lines: readonly string[]): string[] => {
    const each = [...new Set(lines)];
    return each.length > LISTED ? [...each.slice(0, LISTED), `and ${String(each.length - LISTED)} more`] : each;
};

/** The layout's faults on the page as it is drawn now. */
export const pageFacts = (): PageFacts => ({ outside: listed(outsideOf()), cut: listed(cutWords()), unnamed: listed(unnamedControls()) });
