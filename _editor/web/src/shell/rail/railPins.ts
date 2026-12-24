import { pagePath } from "@intentic/sandbox-contract/app-routes";
import { computed, type ComputedRef, shallowRef } from "vue";
import { z } from "zod";
import { railPinsKey, storedJson, storeJson } from "../../app/storage/browserStorage";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { page, type PageLink } from "../../lib/routes/links";
import { ASKS_VIEW_ID } from "../../workbench/views/registry";
import { railKey } from "./railMemory";

// A reader's per-tile override of the default rail table (registry.ts's `RAIL_GROUPS`), for the one tile the
// default is wrong about for them. Kept by page (railMemory.ts `railKey`), not view id, so pinning one of an extension's
// several same-id tiles (e.g. one Komodo connection) doesn't drag its siblings on, and not by address, which names the
// frame and the sandbox a tile opens in. Per sandbox, and the signed-in account's own: a setting of the reader's.

const StoredPinsSchema = z.array(z.string());

const storageKey = (sandboxId: string | undefined): string => railPinsKey(sandboxId ?? `local`);

// A tile that took another's place keeps the reader's pin on it: the Approvals tile became Asks on 2026-12-19, its view a
// board opened from Asks with no tile of its own. Keyed as `railKey` keys a tile: by its page below the frame.
const pageKey = (link: PageLink): string => `/${pagePath(link)}`;
const MOVED_PINS: ReadonlyMap<string, string> = new Map([[pageKey(page.extension(`approvals`)), pageKey(page.extension(ASKS_VIEW_ID))]]);

// An unreadable payload isn't a preference: falls back to the default table rather than a half-parsed list.
const readPins = (sandboxId: string | undefined): ReadonlySet<string> =>
    new Set((storedJson(storageKey(sandboxId), StoredPinsSchema) ?? []).map(railKey).map((key) => MOVED_PINS.get(key) ?? key));

// Bumped on every write and read by `pinned` purely to invalidate it, since localStorage isn't reactive.
// allow(module-state): a counter invalidating reads of the stored pins
const writes = shallowRef(0);

export interface RailPins {
    /** The pinned tiles, by their keys (railKey), not their addresses: ask `isPinned` with an address. */
    readonly pinned: ComputedRef<ReadonlySet<string>>;
    readonly isPinned: (to: string) => boolean;
    readonly toggle: (to: string) => void;
}

export function useRailPins(): RailPins {
    const { activeSandboxId } = useSandbox();
    const pinned = computed<ReadonlySet<string>>(() => {
        void writes.value;
        return readPins(activeSandboxId.value);
    });
    const toggle = (to: string): void => {
        const key = railKey(to);
        const next = new Set(pinned.value);
        if (!next.delete(key)) {
            next.add(key);
        }
        storeJson(storageKey(activeSandboxId.value), [...next]);
        writes.value += 1;
    };
    return { pinned, isPinned: (to: string): boolean => pinned.value.has(railKey(to)), toggle };
}
