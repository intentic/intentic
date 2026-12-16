import { sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { shallowReactive } from "vue";

// A CHANGE THAT SAVES ITSELF, KEPT BY THE APP RATHER THAN BY THE VIEW IT WAS MADE IN. A settings panel that saves as it
// goes waits a moment before it writes, so a run of clicks is one write; each panel used to keep that moment in a timer
// of its own, in its own setup, and each did something different with it when the panel went away. The roles page
// cancelled it, so a switch flipped just before leaving was lost while it still looked flipped; the areas page sent it
// on its way out, and a refusal then landed in a component nobody would draw again; a person's panel marked itself saved
// before its write was even asked for, and the write could be turned away behind another roster write unheard.
//
// So the waiting write lives here, under a key naming what it writes (`roles/<id>`, `areas/<id>`, one person's access),
// at module scope: a view's unmount neither cancels nor owns it. Each key waits out its own delay, a newer value
// replacing the one waiting; a key whose write is on its way holds the next one until that write has landed, then sends
// only the newest, so two writes for one thing never race and none is turned away. Leaving the page (`pagehide`) sends
// whatever still waits, best effort, since nothing after it is sure to run. What a key's last write came to is kept per
// sandbox: a view opened again reads a refusal it was not there to hear, and the next change to that key is its retry.
// A write that landed over a change made elsewhere to a field it changed too says which (`clashed`), the same way and
// as long: the reader's value is what was stored, and they are the one who should know whose it replaced.
//
// A sandbox switch drops what waits for the sandbox being left rather than sending it: the writes go through the
// active sandbox's doors, which by the time a switch is heard already point at the next one, where it would land on
// another sandbox's role or area of the same name.

/** Where a key's write stands. No record at all is the quiet case: nothing waits, nothing is on its way, the last one landed. */
export type AutosaveRecord =
    /** Waiting out its delay, or behind the write ahead of it. */
    | { readonly state: `waiting` }
    | { readonly state: `saving` }
    /** The last write was refused, with what refused it; kept until the key's next change. */
    | { readonly state: `failed`; readonly error: unknown }
    /**
     * The last write landed, over a change made elsewhere to fields it changed too, which it names as its writer does
     * (rebase.ts `clashedFields`); kept until the key's next change.
     */
    | { readonly state: `clashed`; readonly fields: readonly string[] };

/** How a write says it landed over a change made elsewhere to these fields of its own. */
export type ClashNote = (fields: readonly string[]) => void;

interface Slot {
    /** The newest change not yet sent, as the write that sends it. */
    next: ((clashed: ClashNote) => Promise<void>) | undefined;
    /** Fields a write here landed over a change made elsewhere to, said once nothing newer waits behind it. */
    clashed: readonly string[];
    timer: ReturnType<typeof setTimeout> | undefined;
    /** A write is on its way; the change after it waits for it to land. Set and cleared synchronously, never by a later tick. */
    busy: boolean;
    /** The send under way, which a flush made while it runs resolves with. */
    sending: Promise<void>;
    /** Whether the sandbox scope is still the one this slot was opened in. */
    readonly same: () => boolean;
    /** The records of the scope it was opened in, so a write landing after a switch writes nowhere anyone reads. */
    readonly records: Map<string, AutosaveRecord>;
}

// What waits, per key, in the sandbox on screen; a switch stops every timer and drops what they held.
const slots = sandboxValue(
    () => new Map<string, Slot>(),
    (left) => {
        for (const slot of left.values()) {
            clearTimeout(slot.timer);
            slot.timer = undefined;
            slot.next = undefined;
        }
    },
);
// What each key's last write came to, for the views drawing it.
const records = sandboxShallowRef(() => shallowReactive(new Map<string, AutosaveRecord>()));

const slotOf = (key: string): Slot => {
    const open = slots.value.get(key);
    if (open !== undefined) {
        return open;
    }
    const slot: Slot = {
        next: undefined,
        clashed: [],
        timer: undefined,
        busy: false,
        sending: Promise.resolve(),
        same: sandboxScopeGuard(),
        records: records.value,
    };
    slots.value.set(key, slot);
    return slot;
};

// What a key's write landed as once nothing newer waits: quiet, or over a change made elsewhere to fields of its own.
const landed = (key: string, slot: Slot): void => {
    const fields = slot.clashed;
    slot.clashed = [];
    if (fields.length === 0) {
        slot.records.delete(key);
        return;
    }
    slot.records.set(key, { state: `clashed`, fields });
};

// Sends the newest change, then whatever arrived while it was on its way and is past its own delay. A failure is kept
// only when nothing newer waits: every write here is the thing whole, so the newer one carries the refused change too.
// Fields a write landed over are gathered until then too, so a change made while it was on its way does not unsay them.
const drain = async (key: string, slot: Slot): Promise<void> => {
    slot.busy = true;
    const clashed: ClashNote = (fields) => {
        slot.clashed = [...new Set([...slot.clashed, ...fields])];
    };
    try {
        while (slot.next !== undefined && slot.timer === undefined && slot.same()) {
            const write = slot.next;
            slot.next = undefined;
            slot.records.set(key, { state: `saving` });
            try {
                await write(clashed);
                if (slot.next === undefined) {
                    landed(key, slot);
                }
            } catch (error) {
                if (slot.next === undefined) {
                    slot.clashed = [];
                    slot.records.set(key, { state: `failed`, error });
                }
            }
        }
    } finally {
        slot.busy = false;
    }
};

// Ends the slot's wait now. The write is asked for before this returns (a view sending on its way out is still there to
// see it asked), unless one is already on its way, which takes this one up as it lands.
const send = (key: string, slot: Slot): Promise<void> => {
    clearTimeout(slot.timer);
    slot.timer = undefined;
    if (!slot.busy) {
        slot.sending = drain(key, slot);
    }
    return slot.sending;
};

/**
 * Saves `value` under `key` through `write` once `delayMs` pass with no newer value for the key. The write's own
 * outcome is the record (`autosaveOf`): it throws to be refused, and tells `clashed` of fields it landed over a change
 * made elsewhere to.
 */
export const autosave = <T, Answer>(key: string, value: T, write: (value: T, clashed: ClashNote) => Promise<Answer>, delayMs: number): void => {
    const slot = slotOf(key);
    slot.next = async (clashed) => {
        await write(value, clashed);
    };
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => void send(key, slot), delayMs);
    slot.records.set(key, { state: `waiting` });
};

/** Sends what waits under `key` (or under every key) now; resolves once it, and anything queued behind it, has landed. */
export const flushAutosave = async (key?: string): Promise<void> => {
    const open = [...slots.value].filter(([at, slot]) => (key === undefined || at === key) && (slot.timer !== undefined || slot.busy));
    await Promise.all(open.map(([at, slot]) => send(at, slot)));
};

/** Drops what waits under `key` unsent, with its record: what it would write is going away. One on its way still lands. */
export const forgetAutosave = (key: string): void => {
    const slot = slots.value.get(key);
    if (slot !== undefined) {
        clearTimeout(slot.timer);
        slot.timer = undefined;
        slot.next = undefined;
        slot.clashed = [];
    }
    records.value.delete(key);
};

/** Where the write under `key` stands, read reactively; undefined once the last one landed. */
export const autosaveOf = (key: string): AutosaveRecord | undefined => records.value.get(key);

// Leaving the page: what still waits goes now, since no timer outlives the page to send it.
globalThis.window?.addEventListener(`pagehide`, () => void flushAutosave());

/** Test seam: what waits is module state, and a timer left from one test would write into the next. */
export const forgetAutosaves = (): void => {
    for (const key of slots.value.keys()) {
        forgetAutosave(key);
    }
    slots.value.clear();
    records.value.clear();
};
