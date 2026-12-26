import { parseJsonWith } from "@intentic/base/json";
import { pagePath } from "@intentic/sandbox-contract/app-routes";
import type { IconName } from "@intentic/ui";
import { computed, type ComputedRef, type Ref, shallowRef, watch } from "vue";
import { z } from "zod";
import { storedValue, storeValue } from "../../app/storage/browserStorage";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { linkOf } from "../../lib/routes/links";

// Rail tiles arrive in waves, each pushing everything below it down as it lands. Once a load completes, the layout
// is remembered per sandbox in localStorage (readable before anything connects) and drawn as dim placeholders next
// load, replaced as each tile wakes. Ghosts are inert, dropped once the live rail is complete, never treated as truth.

// One tile in the rail's run; the identity SectionTile builds on. A badge is never kept: it's live state, and a
// remembered count would already be stale.
export interface RailTile {
    readonly id: string;
    readonly to: string;
    readonly label: string;
    readonly icon?: IconName;
    // Letters drawn in place of the icon (Activation.monogram): the open project's, on the Projects tile.
    readonly monogram?: string;
}

/**
 * A tile's identity, which its address is not: that names the frame and the sandbox it opens in (`/s/<sandbox>/agents`),
 * while a tile is the same tile in either frame, and a reader's pins and this memory were kept by the address it had
 * before frames (before 2026-11-04). So it is its page below the frame (`/agents`, `/ext/komodo/main`), the form those
 * kept ones read as; an address that names no page is its own identity.
 */
export const railKey = (to: string): string => {
    const link = linkOf(to);
    return link === undefined ? to : `/${pagePath(link)}`;
};

// A tile held open for a tile not back yet; same shape as RailTile, flagged, so the rail renders one list, not a
// parallel placeholder template.
export type GhostTile = RailTile & { readonly ghost: true };

const asGhost = (tile: RailTile): GhostTile => ({ ...tile, ghost: true });

const storageKey = (sandboxId: string | undefined): string => `intentic.railTiles.${sandboxId ?? `local`}`;

// Icon kept as a plain string; an unknown name falls back, costing the placeholder its glyph, not its tile.
const StoredTilesSchema = z.array(
    z.object({
        id: z.string(),
        to: z.string(),
        label: z.string(),
        icon: z.string().optional(),
    }),
);

// Bumped on every write and read by `rememberedTiles` purely to invalidate it, since localStorage isn't reactive.
// allow(module-state): a counter invalidating reads of the remembered tiles
const writes = shallowRef(0);

const readTiles = (sandboxId: string | undefined): readonly RailTile[] => {
    const raw = storedValue(storageKey(sandboxId));
    if (raw === undefined) {
        return [];
    }
    // An unreadable or stale-shaped payload counts as no memory; the rail just grows as if none was remembered.
    return (parseJsonWith(raw, StoredTilesSchema) as readonly RailTile[] | undefined) ?? [];
};

// What the rail knows now besides the tiles it keeps, so a remembered tile it has since learned it no longer keeps is not
// held open for a tile that will never come back as one.
export interface RailMemoryFacts {
    /** Every tile loaded so far, kept on the rail or not (behind More, or on it only by the visit): a remembered tile among
     *  them is already answered, so it holds no placeholder, which beside a visited tile drew the same tile twice. */
    readonly known?: Ref<readonly RailTile[]>;
    /** Whether the rail still keeps this tile by its rules today (permanent, or pinned). A tile kept by a rule since
     *  changed (Run, permanent until 2026-11-24) was held dim and inert until the rail settled, and forever where it never
     *  did. */
    readonly keeps?: (tile: RailTile) => boolean;
}

// Ghost tiles to draw beside the live ones, plus the writer that keeps them current. `settled` (the rail is
// complete) decides when a stale ghost is finally dropped and when the memory is worth overwriting.
export function useRailMemory(live: Ref<readonly RailTile[]>, settled: Ref<boolean>, facts: RailMemoryFacts = {}): ComputedRef<readonly GhostTile[]> {
    const { activeSandboxId } = useSandbox();
    const remembered = computed<readonly RailTile[]>(() => readTiles(activeSandboxId.value));

    // Compares against the last written payload so a badge-only recompute doesn't write on every poll.
    let written: string | undefined;
    watch(
        [settled, live, activeSandboxId] as const,
        ([isSettled, tiles, sandboxId]) => {
            // An empty run means mid-teardown (the core tiles are unconditional); writing it would erase a good memory.
            if (!isSettled || tiles.length === 0) {
                return;
            }
            const key = storageKey(sandboxId);
            const payload = JSON.stringify(tiles.map(({ id, to, label, icon }) => ({ id, to, label, ...(icon === undefined ? {} : { icon }) })));
            if (written === `${key}|${payload}`) {
                return;
            }
            written = `${key}|${payload}`;
            storeValue(key, payload);
            writes.value += 1;
        },
        { immediate: true },
    );

    return computed<readonly GhostTile[]>(() => {
        if (settled.value) {
            return [];
        }
        // Matched by page, not id: several tiles from one extension can share an id but not a page.
        const present = new Set([...live.value, ...(facts.known?.value ?? [])].map((tile) => railKey(tile.to)));
        const keeps = facts.keeps ?? (() => true);
        return remembered.value.filter((tile) => !present.has(railKey(tile.to)) && keeps(tile)).map(asGhost);
    });
}

/**
 * The tiles a sandbox's rail last kept in this browser (its permanent ones and the reader's pins), whether or not it is
 * the one open: what lists a sandbox's places without opening it draws them (the OS's dock). Empty for one never opened here.
 * Reactive to the rail's own writes in this page.
 */
export const rememberedTiles = (sandboxId: string): readonly RailTile[] => {
    void writes.value;
    return readTiles(sandboxId);
};
