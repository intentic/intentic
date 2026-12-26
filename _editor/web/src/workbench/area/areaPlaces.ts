import type { NavGroup, SplitArea } from "@intentic/ui";
import { type ComputedRef, computed, defineComponent, h, markRaw } from "vue";
import type { HubTab } from "../hub/hubNav";
import AreaIndex from "./AreaIndex.vue";
import HubSectionSwitcher from "../hub/HubSectionSwitcher.vue";
import { doorTo } from "../navigation/doors";

/* AN AREA'S PLACES (2026-12-20): what the column beside the rail lists on every page of an area (the Inbox and its sources'
   boards, Asks and the boards that keep what was approved), drawn by <SplitView> through the kit's area context
   (@intentic/ui splitArea.ts). Each place is an address, so the column is navigation on every page of the area, the open
   one picked, and a page's own narrowing (a repository, a platform) stays in its header. */

/** One place in an area: a hub row (slug, name, glyph, chip) with the address it opens. */
export interface AreaPlace extends HubTab {
    readonly to: string;
}

export interface AreaPlaces {
    /** The area's name, at the column's head: the rail tile's name. */
    readonly title: string;
    /** The area's own page, pinned at the top: everything at once, the place its tile opens. */
    readonly home: AreaPlace;
    readonly groups: readonly NavGroup<AreaPlace>[];
    /** The open place's slug: the page on screen, or the filter of it the address names. */
    readonly open: string;
}

/** Every place, the pinned one first, in the column's order. */
const areaRows = (places: AreaPlaces): readonly AreaPlace[] => [places.home, ...places.groups.flatMap((group) => group.items)];

/**
 * The kit's area for a page, from its places: undefined for a page in no area. The column and its folded control are
 * made once and read the places as they change, so a count moving repaints a row rather than remounting the column.
 */
export const splitAreaOf = (places: ComputedRef<AreaPlaces | undefined>): ComputedRef<SplitArea | undefined> => {
    const index = markRaw(
        defineComponent({
            name: `AreaColumn`,
            setup: () => () => (places.value === undefined ? null : h(AreaIndex, { places: places.value })),
        }),
    );
    const compact = markRaw(
        defineComponent({
            name: `AreaSwitcher`,
            setup: () => () => {
                const shown = places.value;
                if (shown === undefined) {
                    return null;
                }
                return h(HubSectionSwitcher, {
                    class: `max-w-full`,
                    groups: [{ key: `home`, items: [shown.home] }, ...shown.groups],
                    active: areaRows(shown).find((place) => place.slug === shown.open),
                    linkTo: (row: HubTab) => doorTo(areaRows(shown).find((place) => place.slug === row.slug)?.to ?? shown.home.to),
                });
            },
        }),
    );
    return computed(() => (places.value === undefined ? undefined : { title: places.value.title, index, compact }));
};
