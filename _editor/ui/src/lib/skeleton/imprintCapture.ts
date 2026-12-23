import type { ImprintNode } from "./imprintModel.js";
import type { StyledAttributes } from "./styledAttributes.js";

// One walk of the page (skeletonImprint.ts): what it has gathered, and when it has gathered enough.

// A capture stops here, keeping what it has: one view's skeleton is worth a few frames of idle time, never more: about
// 10 ms for the 400 nodes of a settings page and 22 for the 1,000 of the agents board (2026-12-23). The clock is only
// read past the first `MIN_NODES`, so a busy thread still gets a usable imprint and never an empty one.
const MAX_NODES = 1_500;
const MIN_NODES = 100;
export const BUDGET_MS = 24;

// Up to the next thousandth of a pixel, which a browser laying out in 64ths of one takes back to the very width it gave. A
// row whose things had just not fitted it came back just fitting them at a tenth, and everything under it a line higher.
export const round = (value: number): number => Math.ceil(value * 1000 - 1e-6) / 1000;

/** Told each thing kept and what it was kept from, for a check that lays the two side by side (`_tools/e2e/skeletons`). */
export type Traced = (node: Exclude<ImprintNode, 0 | 1>, source: Element | Text) => void;

export interface Capture {
    readonly table: string[];
    readonly indices: Map<string, number>;
    readonly range: Range;
    readonly top: number;
    readonly bottom: number;
    readonly deadline: number;
    readonly styled: StyledAttributes;
    readonly traced: Traced | undefined;
    nodes: number;
    /** How far the scrollers walked into are scrolled: a row is where it stands in its list, not in the window. */
    scrolled: number;
    /** What the transforms walked into draw everything at: a measure divided by it is the size it was laid out at. */
    scale: number;
    /** The clock ran out before the walk did. */
    cut: boolean;
}

export const intern = (capture: Capture, value: string): number => {
    const known = capture.indices.get(value);
    if (known !== undefined) {
        return known;
    }
    const index = capture.table.push(value) - 1;
    capture.indices.set(value, index);
    return index;
};

export const spent = (capture: Capture): boolean => {
    if (capture.nodes < MIN_NODES || (capture.nodes < MAX_NODES && performance.now() <= capture.deadline)) {
        return false;
    }
    capture.cut ||= capture.nodes < MAX_NODES;
    return true;
};

export const outsideBand = (capture: Capture, top: number, bottom: number): boolean =>
    bottom + capture.scrolled < capture.top || top + capture.scrolled > capture.bottom;
