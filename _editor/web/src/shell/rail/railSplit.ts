import { computed, type ComputedRef, type Ref } from "vue";
import type { MarkStep } from "../../features/tour/tourMarks";
import { onRail } from "../../workbench/views/registry";
import { type RailPins, useRailPins } from "./railPins";
import type { SectionTile } from "./sectionTiles";

// WHICH SECTIONS A RAIL DRAWS AND WHICH IT KEEPS BEHIND MORE, for both rails: the desktop's (ShellDesktop.vue) and the
// phone's (MobileRail.vue). onRail (registry.ts) holds the rule; this supplies its live facts, the reader's pins and the
// page on screen, so a section the desktop keeps off its rail is off the phone's too.
export interface RailSplit {
    readonly pins: RailPins;
    /** On the rail now: permanent, pinned, badging, or the page being visited. In rail order, as `tiles` came. */
    readonly onRailTiles: ComputedRef<readonly SectionTile[]>;
    /** Off the rail AT REST, alphabetically. A visited section stays here (marked as where you are) while its tile also sits
     *  on the rail, so the list keeps the same rows in the same places between openings. */
    readonly moreTiles: ComputedRef<readonly SectionTile[]>;
}

/** Which getting-started marks a rail tile carries: the page each step is done on. Only the current one draws (TourMark). The
 *  Sandbox hub's (models) rides the phone's More tile, behind which its page is (PhoneRailMore.vue). */
const RAIL_MARKS = new Map<string, readonly MarkStep[]>([
    [`workspace`, [`work`]],
    [`agents`, [`agent`, `board`, `land`]],
]);
export const railMarks = (id: string): readonly MarkStep[] => RAIL_MARKS.get(id) ?? [];

export function useRailSplit(tiles: Readonly<Ref<readonly SectionTile[]>>, isNavActive: (to: string) => boolean): RailSplit {
    const pins = useRailPins();
    const onRailTiles = computed<readonly SectionTile[]>(() =>
        tiles.value.filter((tile) => onRail(tile, { pinned: pins.isPinned(tile.to), active: isNavActive(tile.to) })),
    );
    const moreTiles = computed<readonly SectionTile[]>(() =>
        tiles.value
            .filter((tile) => !onRail(tile, { pinned: pins.isPinned(tile.to), active: false }))
            .toSorted((left, right) => left.label.localeCompare(right.label)),
    );
    return { pins, onRailTiles, moreTiles };
}
