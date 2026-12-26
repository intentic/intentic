import { getCurrentScope, onScopeDispose, type Ref, ref, shallowRef, watch } from "vue";
import { accountKeys, removeStoredValue, settingKeys, storedJson, storedKeys, type StoredJsonValue, type StoredSchema, storeJson } from "../lib/browserStorage.js";

// WHAT A VIEW KEEPS WHILE ITS READER IS SOMEWHERE ELSE (2026-12-26). Leaving a section unmounts it, so whatever was only in
// a component's own state was gone on the way back. Everything a reader sets is one of four kinds, and the kind alone says
// how long it is kept, counted from when they were last there, so a section used every day never forgets:
//
// - `filter`: it hides rows (a search, a status, a time window). The working day: overnight, a list that is short for a
//   reason nobody remembers reads as "nothing is here", the one way remembering is worse than forgetting.
// - `place`: what was open, or which part of the view was picked. Over a weekend: a stale one costs a single press.
// - `draft`: what was typed into a form and not saved yet (useKeptForm.ts). Over a weekend, as a place. Never a secret.
// - `look`: how it is drawn (an order, a layout, a grouping). For good, and in every sandbox: it hides nothing.
//
// All but a look are kept per sandbox, since they name things of one, and go at sign-out; a look is the account's
// setting. What is in the address is kept by the shell's doors on this same store (web's workbench/navigation/doors.ts), so a
// view needs `useRemembered` only for what its address does not say. A filter that comes back must be on screen, with a way
// to clear it, and the empty list must say it is on.

/** Which kind of thing is kept, and so for how long. */
export type Keep = `filter` | `place` | `draft` | `look`;

const HOUR_MS = 60 * 60_000;

/** How long each kind is kept after its reader was last there. */
export const KEEP_MS: Readonly<Record<Keep, number>> = {
    filter: 12 * HOUR_MS,
    place: 72 * HOUR_MS,
    draft: 72 * HOUR_MS,
    look: Number.POSITIVE_INFINITY,
};

const RECENT = `intentic.recent.`;
const recentKey = accountKeys(RECENT);
const lookKey = settingKeys(`intentic.look.`);

// Whose filters and places these are, handed in by the app: the open sandbox's id. A kit drawn with no sandbox (the design
// kit, a window on a folder) keeps them under one name of its own.
// allow(module-state): the app's one answer to which sandbox is open
const scopeOf = shallowRef<() => string | undefined>(() => undefined);

/** Hands the kit the sandbox that filters and places are kept for; the app's to call, once. */
export const rememberPer = (scope: () => string | undefined): void => {
    scopeOf.value = scope;
};

/** The sandbox filters and places are kept for now. Reactive. */
export const memoryScope = (): string => scopeOf.value() ?? `local`;

interface Kept {
    readonly value: StoredJsonValue;
    /** When its reader was last there. */
    readonly at: number;
}

const KeptSchema: StoredSchema<Kept> = {
    safeParse: (input) => {
        if (typeof input !== `object` || input === null || Array.isArray(input)) {
            return { success: false };
        }
        // SAFETY: a non-null, non-array JSON object, so its members are read by name.
        const { value, at } = input as { readonly [key: string]: StoredJsonValue | undefined };
        return value === undefined || typeof at !== `number` ? { success: false } : { success: true, data: { value, at } };
    },
};

const keyOf = (id: string, keep: Keep, scope: string): string => (keep === `look` ? lookKey(id) : recentKey(scope, id));

// Once a page load, what is past every window goes: a view's own reading only ever drops the one entry it asks for.
let swept = false;
const sweep = (now: number): void => {
    if (swept) {
        return;
    }
    swept = true;
    for (const key of storedKeys(RECENT)) {
        const kept = storedJson(key, KeptSchema);
        if (kept === undefined || now - kept.at >= KEEP_MS.place) {
            removeStoredValue(key);
        }
    }
};

/** What was kept under `id`, while its kind still keeps it. */
export const recall = (id: string, keep: Keep, scope: string = memoryScope(), now: number = Date.now()): StoredJsonValue | undefined => {
    sweep(now);
    const kept = storedJson(keyOf(id, keep, scope), KeptSchema);
    return kept !== undefined && now - kept.at < KEEP_MS[keep] ? kept.value : undefined;
};

/** Keeps `value` under `id` from now; undefined forgets it. */
export const remember = (id: string, keep: Keep, value: StoredJsonValue | undefined, scope: string = memoryScope(), now: number = Date.now()): void => {
    const key = keyOf(id, keep, scope);
    if (value === undefined) {
        removeStoredValue(key);
        return;
    }
    storeJson(key, { value, at: now } satisfies Kept);
};

const same = (left: StoredJsonValue | undefined, right: StoredJsonValue | undefined): boolean =>
    left === right || (typeof left === `object` && typeof right === `object` && JSON.stringify(left) === JSON.stringify(right));

/**
 * A `ref` that is still what its reader left it at when they come back to the view.
 *
 * @param id Names it among everything kept, `<view>.<what>` (`audit.action`), the item it belongs to after that.
 * @param fallback What it is when nothing is kept, and what is not worth keeping: set back to it, the entry goes.
 * @param keep Which kind it is, and so how long it is kept.
 * @param offered The values it may take, when they are a fixed set: one kept from before a set changed reads as `fallback`.
 */
// A switch and a text are any switch and any text, as `ref` reads them, not only the value they start at.
export function useRemembered(id: string, fallback: boolean, keep: Keep): Ref<boolean>;
export function useRemembered(id: string, fallback: string, keep: Keep): Ref<string>;
export function useRemembered<T extends StoredJsonValue | undefined>(id: string, fallback: T, keep: Keep, offered?: readonly T[]): Ref<T>;
export function useRemembered<T extends StoredJsonValue | undefined>(id: string, fallback: T, keep: Keep, offered?: readonly T[]): Ref<T> {
    const fits = (value: StoredJsonValue): boolean =>
        offered === undefined
            ? fallback === undefined || (typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback))
            : offered.some((option) => same(option, value));
    const read = (scope: string): T => {
        const kept = recall(id, keep, scope);
        // SAFETY: one of the values offered, or of the fallback's own shape, checked just above.
        return kept !== undefined && fits(kept) ? (kept as T) : fallback;
    };

    // The sandbox it was read for, since the open one may already be another by the time a view is torn down.
    let scope = memoryScope();
    const state = ref(read(scope)) as Ref<T>;
    const keepNow = (): void => remember(id, keep, same(state.value, fallback) ? undefined : state.value, scope);

    let adopting = false;
    watch(
        state,
        () => {
            if (!adopting) {
                keepNow();
            }
        },
        { flush: `sync`, deep: true },
    );
    // Another sandbox opened under a view that stayed: its own is read, and nothing of the last one's is written over it.
    watch(
        memoryScope,
        (next) => {
            keepNow();
            scope = next;
            adopting = true;
            state.value = read(next);
            adopting = false;
        },
        { flush: `sync` },
    );
    // Counted from the way out rather than from the last change, or a filter set in the morning and read all day would be
    // gone by the evening.
    if (getCurrentScope() !== undefined) {
        onScopeDispose(() => {
            if (!same(state.value, fallback)) {
                keepNow();
            }
        });
    }
    return state;
}
