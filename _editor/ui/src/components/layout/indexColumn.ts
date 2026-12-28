import { computed, type WritableComputedRef } from "vue";
import { definePreference } from "../../composables/preference.js";
import { uiLength } from "../../composables/appPixels.js";

/* THE INDEX COLUMN'S SIZE, SET BY HAND (<SplitView> docks it, <SideColumn> draws it). In app pixels (appPixels.ts). */

// 17rem fits a package path in the index's 13px mono (the documentation's `_sandbox/privacy-detect`) beside its mark.
export const INDEX_WIDTH = 272;
// Under this a settings row is an icon and an ellipsis.
export const MIN_INDEX_WIDTH = 200;
export const MAX_INDEX_WIDTH = 480;
/** What a page keeps beside its index: the split's own fold (48rem) less an index at its first width. */
export const INDEX_KEEPS = 496;

const clampIndexWidth = (px: number): number => Math.round(Math.max(MIN_INDEX_WIDTH, Math.min(px, MAX_INDEX_WIDTH)));

/**
 * How wide every index is: one width, so the body starts on the same line from view to view. Worn on <html> too, so a
 * placeholder drawn from a view's last look has today's width rather than the one it was taken at.
 */
export const indexWidth = definePreference<number>({
    key: `ui-index-width`,
    read: (raw) => {
        const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
        return Number.isFinite(parsed) ? clampIndexWidth(parsed) : INDEX_WIDTH;
    },
    write: String,
    apply: (px) => document.documentElement.style.setProperty(`--ui-index-width`, uiLength(px)),
});
export const INDEX_WIDTH_CSS = `var(--ui-index-width)`;

// The indexes tucked into their bars, by the name at their head. Each on its own: a contact list put away for room to read
// is no reason for Settings to open without its sections.
const tuckedIndexes = definePreference<readonly string[]>({
    key: `ui-index-tucked`,
    read: (raw) => (raw === null || raw === `` ? [] : raw.split(`\n`)),
    write: (names) => (names.length === 0 ? null : names.join(`\n`)),
});

/** Whether the index headed `name` is tucked into its bar, kept for the next visit. */
export const useIndexTucked = (name: () => string): WritableComputedRef<boolean> =>
    computed({
        get: () => tuckedIndexes.value.includes(name()),
        set: (tucked) => {
            const others = tuckedIndexes.value.filter((each) => each !== name());
            tuckedIndexes.value = tucked ? [...others, name()] : others;
        },
    });
