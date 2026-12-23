import { allLoaded, type Loaded } from "@intentic/extension-api";
import { computed, type ComputedRef, type Ref } from "vue";
import type { RouteLocationNormalizedLoaded } from "vue-router";
import { CONNECTED } from "./slices";

// WHAT THE PAGE LISTS COMES FROM BOTH READS: what is connected, and the tiles the extensions add. Until 2026-12-23 it drew
// before either, as a catalogue of the eight tiles the app itself brings, Devices 0, and that same catalogue at the address
// of one tile, and swapped it all when they landed. A read that failed waits for nothing: the notice above says it, and
// what the app brings is still there to connect.

const LISTED: Loaded<unknown> = { state: `ready`, data: undefined, refreshing: false, refreshError: undefined };

interface ListedRegion {
    /** The page's wait, over once nothing it lists is still being read. */
    readonly listed: ComputedRef<Loaded<unknown>>;
    /** The name the page's look is remembered under: a tile's page, the slice named, or the page's own choice of one. */
    readonly imprint: ComputedRef<string>;
    /** What its outline is drawn for: one tile's page, or a slice of the catalog. */
    readonly outline: ComputedRef<{ tile: boolean; category: boolean }>;
}

export const listedRegion = (
    reads: readonly Readonly<Ref<Loaded<unknown>>>[],
    route: Pick<RouteLocationNormalizedLoaded, `params`>,
    slice: Readonly<Ref<string>>,
): ListedRegion => {
    const tile = computed(() => [route.params[`entry`]].flat()[0] ?? ``);
    return {
        listed: computed(() => {
            const read = allLoaded(reads.map((one) => one.value));
            return read.state === `waiting` ? read : LISTED;
        }),
        imprint: computed(() => {
            if (tile.value !== ``) {
                return `connections:tile/${tile.value}`;
            }
            return slice.value === `` ? `connections.list` : `connections:${slice.value}`;
        }),
        outline: computed(() => ({ tile: tile.value !== ``, category: slice.value !== `` && slice.value !== CONNECTED })),
    };
};
