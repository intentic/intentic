import { sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { shallowRef, type ShallowRef, triggerRef, watch } from "vue";
import { SandboxHttpError } from "./sandboxHttpError";
import { useEndpoint } from "../endpoint/useEndpoint";

// A value fetched per workspace path, on first ask, from a daemon that may not have an address yet. Shared by the
// attachment thumbnail cache and the attachment text peek, which differ only in what one path fetches: the race
// against the sandbox's boot, and what counts as a final refusal, are the same question for both.

// The daemon's final answer: gone (404), refused (400), or over the route's size ceiling (413). Anything else says
// nothing about the file (no endpoint yet, a dropped connection, a mid-boot 5xx).
const isRefusal = (error: unknown): boolean => error instanceof SandboxHttpError && [400, 404, 413].includes(error.status);

// Backoff schedule for a fetch that may just be racing the daemon's boot; running out ends the chain, not the path.
const RETRY_MS = [200, 600, 1_500, 4_000, 8_000];

export interface LazyByPath<T> {
    /** The cached value, starting the fetch on first ask. Undefined while in flight, and forever once refused. */
    readonly get: (path: string) => T | undefined;
    /** The value held now, asking for nothing: for a reader not yet sure it wants the file. */
    readonly peek: (path: string) => T | undefined;
    /** Files a value this window already holds, so nothing is asked of the daemon for that path. */
    readonly put: (path: string, value: T) => void;
    /** Files a value its owner gives up, held to the budget and let go like a fetched one from now on. */
    readonly take: (path: string, value: T) => void;
    /** Forgets a path, so the next ask fetches it again. */
    readonly drop: (path: string) => void;
}

/**
 * For values holding what the garbage collector will not take back, as an object URL holds its bytes: how much the
 * fetched ones may hold between them, and how one is let go. A value filed by `put` is its owner's, never weighed here
 * and never let go.
 */
export interface Holding<T> {
    readonly budget: number;
    readonly weigh: (value: T) => number;
    /** Which values are on screen now, and so stay whatever they weigh; asked once per sweep. */
    readonly shown: () => (value: T) => boolean;
    readonly release: (value: T) => void;
}

// How long a value stays after it was last asked for, whatever the budget: an answer is on screen only a render after
// it lands, and something that reads a picture without drawing it asks again as soon as it goes.
const JUST_ASKED_MS = 60_000;

interface Entry<T> {
    // Each path its own ref, so an answer wakes what reads that path rather than everything that reads any.
    readonly value: ShallowRef<T | undefined>;
    // What it holds of the budget; undefined for a value filed by `put`, and until there is one.
    weight: number | undefined;
    askedAt: number;
}

interface Entries<T> {
    // Least recently asked first, where there is a budget to keep.
    readonly at: Map<string, Entry<T>>;
    weight: number;
}

interface HeldValues<T> {
    /** The value a path has now, asking for nothing. */
    readonly peek: (path: string) => T | undefined;
    /** The same for a reader: what is read is recent again, and a path with none yet wakes its reader once it has. */
    readonly read: (path: string) => T | undefined;
    /** Files a path's value; `weight` is what it holds of the budget, undefined for one that is its owner's. */
    readonly file: (path: string, value: T, weight: number | undefined) => void;
    readonly forget: (path: string) => void;
}

// The values themselves, and what they hold between them. `forgotten` hears every path let go, a swept one too.
const heldValues = <T>(holding: Holding<T> | undefined, forgotten: (path: string) => void): HeldValues<T> => {
    const entries = sandboxShallowRef<Entries<T>>(
        () => ({ at: new Map(), weight: 0 }),
        (previous) => previous.at.forEach((entry) => letGo(previous, entry)),
    );

    // Takes a fetched value's weight back out of the budget and gives up what it holds.
    const letGo = (from: Entries<T>, entry: Entry<T>): void => {
        const value = entry.value.value;
        if (entry.weight === undefined || value === undefined) {
            return;
        }
        from.weight -= entry.weight;
        entry.weight = undefined;
        holding?.release(value);
    };

    const entryAt = (path: string): Entry<T> => {
        const { at } = entries.value;
        const had = at.get(path);
        if (had !== undefined) {
            return had;
        }
        const made: Entry<T> = { value: shallowRef(), weight: undefined, askedAt: 0 };
        at.set(path, made);
        return made;
    };

    // Whatever reads the path is woken even when it had no value yet, since its next ask starts over.
    const forget = (path: string): void => {
        const held = entries.value;
        const entry = entryAt(path);
        letGo(held, entry);
        held.at.delete(path);
        forgotten(path);
        entry.value.value = undefined;
        triggerRef(entry.value);
    };

    // Past the budget the least recently asked go first, never one on screen or only just asked for.
    const sweep = (): void => {
        const held = entries.value;
        if (holding === undefined || held.weight <= holding.budget) {
            return;
        }
        const shown = holding.shown();
        const before = performance.now() - JUST_ASKED_MS;
        for (const [path, entry] of [...held.at]) {
            if (held.weight <= holding.budget || entry.askedAt > before) {
                return;
            }
            const value = entry.value.value;
            if (value !== undefined && (entry.weight ?? 0) > 0 && !shown(value)) {
                forget(path);
            }
        }
    };

    return {
        peek: (path) => entries.value.at.get(path)?.value.value,
        read: (path) => {
            const entry = entryAt(path);
            if (holding !== undefined) {
                const { at } = entries.value;
                entry.askedAt = performance.now();
                at.delete(path);
                at.set(path, entry);
            }
            return entry.value.value;
        },
        file: (path, value, weight) => {
            const held = entries.value;
            const entry = entryAt(path);
            letGo(held, entry);
            entry.weight = weight;
            held.weight += weight ?? 0;
            entry.value.value = value;
            sweep();
        },
        forget,
    };
};

// Calls off the retry a path's chain is waiting out, if it is waiting one out; says whether it was.
const callOff = (sleeping: Map<string, ReturnType<typeof setTimeout>>, path: string): boolean => {
    clearTimeout(sleeping.get(path));
    return sleeping.delete(path);
};

export const lazyByPath = <T>(load: (path: string) => Promise<T>, holding?: Holding<T>): LazyByPath<T> => {
    // All of it one sandbox's: a path names a file on the daemon it was read from, so a switch starts the cache over,
    // lets go of the chains sleeping for the old one, and drops whatever answer that one still sends.
    const values = heldValues(holding, (path) => asked.value.delete(path));
    // Every path anything has asked about, whatever came of it; the set a newly resolved address re-tries.
    const asked = sandboxValue(() => new Set<string>());
    // The attempt chain running for a path, backoff sleeps included; a path leaves only when its chain ends. A chain whose
    // path was dropped since, or taken over by another, is nobody's: its answer is the file as it was, so it is let go.
    const loading = sandboxValue(() => new Map<string, symbol>());
    // The timer of a chain waiting out backoff, so a resolved address can cancel it and retry immediately.
    const sleeping = sandboxValue(
        () => new Map<string, ReturnType<typeof setTimeout>>(),
        (timers) => timers.forEach((timer) => clearTimeout(timer)),
    );
    // Paths the daemon refused for good; these stay parked and the caller keeps drawing whatever it has without one.
    const refused = sandboxValue(() => new Set<string>());

    const attempt = (path: string, tries = 0, chain = Symbol(path)): void => {
        const here = sandboxScopeGuard();
        const wanted = (): boolean => here() && loading.value.get(path) === chain;
        loading.value.set(path, chain);
        void load(path).then(
            (value) => {
                if (!wanted()) {
                    holding?.release(value);
                    return;
                }
                loading.value.delete(path);
                values.file(path, value, holding?.weigh(value));
            },
            (error: unknown) => {
                if (!wanted()) {
                    return;
                }
                if (isRefusal(error)) {
                    loading.value.delete(path);
                    refused.value.add(path);
                    return;
                }
                const delay = RETRY_MS[tries];
                if (delay === undefined) {
                    loading.value.delete(path);
                    return;
                }
                // Still claimed while the chain sleeps: dropping it would let a re-render start a second chain beside it.
                sleeping.value.set(
                    path,
                    setTimeout(() => {
                        sleeping.value.delete(path);
                        attempt(path, tries + 1, chain);
                    }, delay),
                );
            },
        );
    };

    // Restarts any backoff-waiting chain once an address resolves; those attempts had nothing to test against.
    watch(useEndpoint().daemonBase, (base) => {
        if (base === undefined || base === ``) {
            return;
        }
        for (const path of [...asked.value].filter((each) => values.peek(each) === undefined && !refused.value.has(each))) {
            // A request already on the wire is left alone: its own handler carries the chain from here.
            if (callOff(sleeping.value, path) || !loading.value.has(path)) {
                attempt(path);
            }
        }
    });

    return {
        get: (path) => {
            const cached = values.read(path);
            if (cached !== undefined) {
                return cached;
            }
            asked.value.add(path);
            if (!loading.value.has(path) && !refused.value.has(path)) {
                attempt(path);
            }
            return undefined;
        },
        peek: values.peek,
        put: (path, value) => {
            asked.value.add(path);
            values.file(path, value, undefined);
        },
        take: (path, value) => {
            asked.value.add(path);
            // Recent from now: whatever drew it from its owner reads it here only on its next render.
            values.read(path);
            values.file(path, value, holding?.weigh(value));
        },
        drop: (path) => {
            // Every trace of the path, or the next ask answers from a parked refusal or a chain still mid-backoff.
            refused.value.delete(path);
            loading.value.delete(path);
            callOff(sleeping.value, path);
            values.forget(path);
        },
    };
};
