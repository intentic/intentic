import { onMounted, onUnmounted, type Ref, shallowRef, type ShallowRef, watch } from "vue";

/* WHICH SANDBOXES STAND ON THE BAR (2026-12-16, the owner agreeing to the audit of the bar): its left end holds as many
   as fit, and the rest go behind one press at the end of them (OsMorePlaces.vue). What is hidden is chosen by what the
   reader needs, never by place alone, so a sandbox with something waiting is never the one put away:
   - the place the screen is in, always;
   - then any that waits on the reader;
   - then the first nine in the roster's order, the ones Super+1–9 reach;
   - then any whose agents work;
   - then the rest, in order.
   Those kept are drawn in the roster's order, so a sandbox that comes forward takes its own place among the others and
   the first nine never move for it while there is room for them. Until then the strip scrolled sideways with no bar to
   say so, and on a laptop's screen a sandbox with a question in it could sit out of sight. */

/** What one sandbox says about itself, as far as choosing where it stands. */
export interface PlaceCall {
    readonly id: string;
    readonly waiting: number;
    readonly working: number;
}

export interface PlacesFit {
    /** On the bar, in the roster's order. */
    readonly shown: readonly string[];
    /** Behind the overflow's press, in the roster's order. */
    readonly hidden: readonly string[];
}

// The places Super+1–9 count.
const NUMBERED = 9;

const rankOf = (place: PlaceCall, index: number, current: string | undefined): number => {
    if (place.id === current) {
        return 0;
    }
    if (place.waiting > 0) {
        return 1;
    }
    if (index < NUMBERED) {
        return 2;
    }
    return place.working > 0 ? 3 : 4;
};

/**
 * Which of `places` (the roster's order) stand on the bar when `room` tiles fit there with the overflow's press beside
 * them, and `roomAll` without it: every one when all of them fit without the press, else the `room` that matter most.
 * Pure.
 */
export const placesFit = (places: readonly PlaceCall[], roomAll: number, room: number, current: string | undefined): PlacesFit => {
    if (places.length <= roomAll) {
        return { shown: places.map((place) => place.id), hidden: [] };
    }
    const kept = new Set(
        places
            .map((place, index) => ({ id: place.id, index, rank: rankOf(place, index, current) }))
            .sort((a, b) => a.rank - b.rank || a.index - b.index)
            .slice(0, Math.max(room, 0))
            .map((entry) => entry.id),
    );
    return {
        shown: places.filter((place) => kept.has(place.id)).map((place) => place.id),
        hidden: places.filter((place) => !kept.has(place.id)).map((place) => place.id),
    };
};

/** How many tiles of `step` pixels fit in `width` after `fixed` pixels of what always stands there. Pure. */
export const tilesIn = (width: number, fixed: number, step: number): number => (step <= 0 ? 0 : Math.max(0, Math.floor((width - fixed) / step)));

// The strip's gap between two tiles, and This computer's own margin after it (`gap-0.5`, `me-1`), in pixels.
const TILE_GAP_PX = 2;
const THIS_COMPUTER_MARGIN_PX = 4;

export interface PlacesRoom {
    /** Sandbox tiles that fit with no overflow press. */
    readonly all: number;
    /** Sandbox tiles that fit beside it, which takes about a tile and a half. */
    readonly withMore: number;
}

/**
 * How many sandbox tiles fit in `strip`, all the places may take, measured again as the screen and what is beside them
 * change, in tiles of `tile`'s width: one that always stands there, of `standing` such (This computer's and the + on
 * Intentic OS's bar). Everything until the first measure.
 */
export function usePlacesRoom(
    strip: Readonly<Ref<HTMLElement | null>>,
    tile: Readonly<Ref<HTMLElement | null>>,
    standing = 2,
): Readonly<ShallowRef<PlacesRoom>> {
    const room = shallowRef<PlacesRoom>({ all: Number.POSITIVE_INFINITY, withMore: Number.POSITIVE_INFINITY });
    const measure = (): void => {
        const width = strip.value?.clientWidth ?? 0;
        const size = tile.value?.offsetWidth ?? 0;
        if (width === 0 || size === 0) {
            return;
        }
        const step = size + TILE_GAP_PX;
        const fixed = standing * step + THIS_COMPUTER_MARGIN_PX;
        const more = Math.ceil(size * 1.5) + TILE_GAP_PX;
        room.value = { all: tilesIn(width, fixed, step), withMore: tilesIn(width, fixed + more, step) };
    };
    let sizes: ResizeObserver | undefined;
    onMounted(() => {
        sizes = new ResizeObserver(measure);
        if (strip.value !== null) {
            sizes.observe(strip.value);
        }
        measure();
    });
    // A strip drawn once its list is in (Intentic Browser's) has no tile to measure until then, and nothing resizes for it.
    watch(tile, measure, { flush: `post` });
    onUnmounted(() => sizes?.disconnect());
    return room;
}
