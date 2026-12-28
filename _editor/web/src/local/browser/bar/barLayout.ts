import { isIconName } from "@intentic/ui/icons";
import type { LocalBrowserBarItem } from "../../../app/environments/localHost";

// WHAT OF A PAGE'S FITS AFTER THE ADDRESS. A page cannot know how wide the bar is or what else stands on it, so it says what
// it has in the order it matters and this decides: names go first, from the last of them on, then whole things, which are
// listed under one button at their end. Nothing of a sandbox's is ever just gone: the page has no other place for it.
//
// Reckoned rather than measured: a bar that draws itself to find out what fits is seen doing it.

/** What a glyph takes, with the gap after it, in rem. */
const GLYPH = 1.875;
const LETTER = 0.4;
const PADDING = 1.25;
/** No name is drawn longer than this (PageBar's `max-w-40`). */
const LONGEST = 10;
const GAUGE = 3;

const hasGlyph = ({ icon }: LocalBrowserBarItem): boolean => icon !== undefined && isIconName(icon);
const has = (list: readonly unknown[] | undefined): boolean => (list?.length ?? 0) > 0;

const nameWidth = (name: string): number => Math.min(LONGEST, name.length * LETTER);
/** Whether it says more where there is room for it. */
const unfolds = (item: LocalBrowserBarItem): boolean => has(item.choices) || ((item.named === true || item.tone !== undefined) && hasGlyph(item));

/** How wide `item` is drawn, in rem: with its name or its choices side by side, or folded. */
export const widthOf = (item: LocalBrowserBarItem, isUnfolded: boolean): number => {
    if (item.choices !== undefined && has(item.choices)) {
        const chosen = item.choices.find((choice) => choice.on === true) ?? item.choices[0];
        return isUnfolded
            ? item.choices.reduce((sum, { label }) => sum + nameWidth(label) + PADDING, 0.5)
            : nameWidth(chosen?.label ?? item.label) + PADDING * 2;
    }
    if (item.gauges !== undefined && has(item.gauges)) {
        return item.gauges.length * GAUGE + PADDING;
    }
    const glyph = hasGlyph(item) ? GLYPH : 0;
    return isUnfolded || glyph === 0 ? glyph + nameWidth(item.label) + PADDING : glyph;
};

export interface Fitted {
    readonly shown: readonly { readonly item: LocalBrowserBarItem; readonly unfolded: boolean }[];
    /** What there is no room for, in its order. */
    readonly more: readonly LocalBrowserBarItem[];
}

/** What of `items` stands in `room` rem, the first of them mattering most. */
export const fitted = (items: readonly LocalBrowserBarItem[], room: number): Fitted => {
    const shown = items.map((item) => ({ item, unfolded: unfolds(item) }));
    const taken = (): number => shown.reduce((sum, { item, unfolded }) => sum + widthOf(item, unfolded), 0);
    // What stands badly keeps its words the longest: folded, it says that something is wrong and not what.
    for (const isTold of [false, true]) {
        for (let at = shown.length - 1; at >= 0 && taken() > room; at -= 1) {
            const last = shown[at];
            if (last !== undefined && (last.item.tone !== undefined) === isTold) {
                shown[at] = { ...last, unfolded: false };
            }
        }
    }
    const kept = shown.length;
    while (shown.length > 0 && taken() + (shown.length < kept ? GLYPH : 0) > room) {
        shown.pop();
    }
    return { shown, more: items.slice(shown.length) };
};

/** The browser's own on that bar: back, forward and reload before the address, and its buttons at the end. */
const OWN = 15;
/** The least the address has: of a sandbox, which goes by its name there, and of a site. */
const ADDRESS = { sandbox: 10, site: 26 } as const;
/** The least the middle has. */
const CENTRE = 11;

/** What is left after the address of a bar `width` rem wide. */
export const roomAfter = (width: number, { hasCentre, isSite }: { readonly hasCentre: boolean; readonly isSite: boolean }): number =>
    width - OWN - (isSite ? ADDRESS.site : ADDRESS.sandbox) - (hasCentre ? CENTRE : 0);
