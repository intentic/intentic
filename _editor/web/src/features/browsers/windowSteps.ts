import { computed, reactive, shallowReactive, watch, type WritableComputedRef } from "vue";
import { uuid } from "../../lib/uuid";
import { agentTurnRunning } from "./agentTurns";
import type { PickFacts } from "./pointing/pointNotes";
import type { Rect } from "./pointing/pointGeometry";
import type { PointPick, PointStore } from "./pointing/usePointing";

// WHAT THE PERSON DID IN ONE OF THE SANDBOX'S BROWSER WINDOWS, kept beyond the view drawing it (2026-12-16): stepped in
// while its agent drove it (Take over), and a Point session (on, its picks and their notes). Both lived in the browser
// view's own refs, so popping Browsers into a window of its own, or docking it back, drew a fresh view that had the
// window read-only again and the picks gone. Now they are this module's, per sandbox and per window name, and every
// editor window tells the others what changed in them over one BroadcastChannel (as the ledger's runs travel,
// workbench/operations/operationWindows.ts), a new window asking for them as it opens. A take-over is let go when the
// turn it was taken from ends, as the agent's next turn starting used to give the window back: both a runner's
// (`startWindowSteps`, shell/editorRunners.ts), not the view's.

/** A pick as it travels between windows: its still as the bytes, its thumbnail made again where it lands. */
interface SharedPick {
    readonly id: number;
    readonly facts: PickFacts;
    readonly box: Rect;
    readonly crop: Rect;
    readonly still: Blob | undefined;
    readonly note: string;
}

interface SharedSteps {
    readonly tookOver: string | undefined;
    readonly pointing: boolean;
    readonly note: string;
    readonly picks: readonly SharedPick[];
}

interface WindowSteps {
    /** Stepped in while its agent drove it: the conversation whose turn it was taken from; undefined while watched. */
    tookOver: string | undefined;
    pointing: boolean;
    note: string;
    picks: PointPick[];
}

type StepsNote =
    | { readonly kind: `hello`; readonly from: string }
    | { readonly kind: `steps`; readonly from: string; readonly to: string | undefined; readonly entries: readonly (readonly [string, SharedSteps])[] };

// allow(module-state): each browser window's steps, by `<sandbox>/<window>`, outliving every view that draws it
const steps = shallowReactive(new Map<string, WindowSteps>());

// The sandbox is the caller's to name: the one the browser view drawing the window stands in.
const keyOf = (sandbox: string | undefined, window: string): string => `${sandbox ?? ``}/${window}`;

const fresh = (): WindowSteps => reactive({ tookOver: undefined, pointing: false, note: ``, picks: [] });

// Read without making one: a view asking about a window nobody stepped into finds nothing to keep.
const read = (sandbox: string | undefined, window: string | undefined): WindowSteps | undefined =>
    window === undefined ? undefined : steps.get(keyOf(sandbox, window));

// Made on the first write.
const entryOf = (sandbox: string | undefined, window: string): WindowSteps => {
    const key = keyOf(sandbox, window);
    const found = steps.get(key);
    if (found !== undefined) {
        return found;
    }
    const made = fresh();
    steps.set(key, made);
    // SAFETY: the map hands back the reactive proxy it was given.
    return steps.get(key) as WindowSteps;
};

/** The person stepped in while its agent drives it, until they hand it back or the agent's turn ends. */
export const takeOverWindow = (sandbox: string | undefined, window: string, agent: string): void => {
    entryOf(sandbox, window).tookOver = agent;
};

/** Handed back: its agent's to drive again. */
export const handBackWindow = (sandbox: string | undefined, window: string): void => {
    const found = read(sandbox, window);
    if (found !== undefined) {
        found.tookOver = undefined;
    }
};

/** Whether the person took `window` over from its agent. */
export const windowTakenOver = (sandbox: string | undefined, window: string | undefined): boolean => read(sandbox, window)?.tookOver !== undefined;

// Where a Point session is kept: the sandbox and the window the view draws now.
interface StepsAt {
    readonly sandbox: () => string | undefined;
    readonly window: () => string | undefined;
}

const field = <K extends `pointing` | `note` | `picks`>(at: StepsAt, name: K, idle: WindowSteps[K]): WritableComputedRef<WindowSteps[K]> =>
    computed({
        get: () => read(at.sandbox(), at.window())?.[name] ?? idle,
        set: (next) => {
            const window = at.window();
            if (window !== undefined) {
                entryOf(at.sandbox(), window)[name] = next;
            }
        },
    });

/** The Point session of whichever window `at` names now, for usePointing to keep its state in. */
export const pointStoreOf = (at: StepsAt): PointStore => ({
    on: field(at, `pointing`, false),
    note: field(at, `note`, ``),
    picks: field(at, `picks`, []),
});

/* ACROSS WINDOWS. */

const share = (entry: WindowSteps): SharedSteps => ({
    tookOver: entry.tookOver,
    pointing: entry.pointing,
    note: entry.note,
    picks: entry.picks.map(({ id, facts, box, crop, still, note }) => ({ id, facts, box, crop, still, note })),
});

// What a change says, the stills by their size: a window told its own state back says nothing again.
const signatureOf = (entry: SharedSteps): string =>
    JSON.stringify({ ...entry, picks: entry.picks.map((pick) => ({ ...pick, still: pick.still?.size })) });

const letGo = (picks: readonly PointPick[]): void => {
    for (const pick of picks) {
        if (pick.thumb !== undefined) {
            URL.revokeObjectURL(pick.thumb);
        }
    }
};

// Another window's steps for `key`, taken in place of this one's: a pick this window holds already keeps its thumbnail.
const take = (key: string, told: SharedSteps): void => {
    const entry = steps.get(key) ?? fresh();
    const held = new Map(entry.picks.map((pick) => [pick.id, pick]));
    const picks = told.picks.map((pick) => {
        const kept = held.get(pick.id);
        if (kept !== undefined && kept.still?.size === pick.still?.size) {
            held.delete(pick.id);
            kept.note = pick.note;
            return kept;
        }
        return reactive({ ...pick, thumb: pick.still === undefined ? undefined : URL.createObjectURL(pick.still) });
    });
    letGo([...held.values()]);
    Object.assign(entry, { tookOver: told.tookOver, pointing: told.pointing, note: told.note, picks });
    if (!steps.has(key)) {
        steps.set(key, entry);
    }
};

// How long a burst of changes (a note being typed) gathers before it is told.
const SAY_MS = 150;

/**
 * Tells the other editor windows what changes in these steps and takes what they tell, asking for theirs as it starts;
 * and lets a take-over go when the turn it was taken from ends. For the `window` runner, whose scope it runs in.
 */
export const startWindowSteps = (channel: BroadcastChannel | undefined = globalThis.BroadcastChannel === undefined ? undefined : new BroadcastChannel(`intentic.browser-steps`)): (() => void) => {
    const self = uuid();
    // What each key was last said as, told or heard: the same again is not said.
    const said = new Map<string, string>();
    const post = (note: StepsNote): void => {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
        channel?.postMessage(note);
    };
    const all = (): (readonly [string, SharedSteps])[] => [...steps.entries()].map(([key, entry]) => [key, share(entry)] as const);
    const heard = (event: MessageEvent<StepsNote>): void => {
        const note = event.data;
        if (note.from === self) {
            return;
        }
        if (note.kind === `hello`) {
            post({ kind: `steps`, from: self, to: note.from, entries: all() });
            return;
        }
        if (note.to !== undefined && note.to !== self) {
            return;
        }
        for (const [key, told] of note.entries) {
            said.set(key, signatureOf(told));
            take(key, told);
        }
    };
    channel?.addEventListener(`message`, heard);
    post({ kind: `hello`, from: self });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopTelling = watch(
        () => all().map(([key, entry]) => `${key}\n${signatureOf(entry)}`),
        () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                const changed = all().filter(([key, entry]) => said.get(key) !== signatureOf(entry));
                for (const [key, entry] of changed) {
                    said.set(key, signatureOf(entry));
                }
                if (changed.length > 0) {
                    post({ kind: `steps`, from: self, to: undefined, entries: changed });
                }
            }, SAY_MS);
        },
    );

    // A take-over lasts the turn it was taken from: once that turn ends the window is the person's anyway, and the
    // agent's next turn finds it its own again. Only a turn seen running and then ending lets go: a window whose board
    // has not loaded yet reads every turn as idle.
    const stopTurns = watch(
        () => [...steps.entries()].filter(([, entry]) => entry.tookOver !== undefined).map(([key, entry]) => `${key}\n${String(agentTurnRunning(entry.tookOver ?? ``))}`),
        (now, before) => {
            const was = new Set(before.filter((line) => line.endsWith(`\ntrue`)));
            for (const line of now) {
                const [key = ``] = line.split(`\n`);
                if (line.endsWith(`\nfalse`) && was.has(`${key}\ntrue`)) {
                    const entry = steps.get(key);
                    if (entry !== undefined) {
                        entry.tookOver = undefined;
                    }
                }
            }
        },
    );

    return () => {
        stopTelling();
        stopTurns();
        clearTimeout(timer);
        channel?.removeEventListener(`message`, heard);
        channel?.close();
    };
};

/** Test seam: every window's steps are module state, and a step left by one test would be in the next. */
export const forgetWindowSteps = (): void => {
    for (const entry of steps.values()) {
        letGo(entry.picks);
    }
    steps.clear();
};
