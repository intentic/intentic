import { type Receipt, sandboxScopeGuard, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { getCurrentScope, onScopeDispose, shallowReactive, watch } from "vue";
import { messageOr } from "./useAsyncAction.js";

// A WRITE THE KIT HOLDS, NOT THE SURFACE IT WAS TYPED IN. A document that saves as it is typed (<MarkdownDocument
// save="auto">) and a name renamed in place (<InlineRename>) used to keep the waiting write, the write on its way and its
// refusal in the component: closing the row or leaving the page within the debounce sent the last sentence from a
// component already on its way out (or, on a closed tab, never), and a refusal landed in state nobody would draw again,
// taking the typed text with it.
//
// So a surface given a key (`draftKey`) hands its write here, at module scope: each key waits out its own delay, a newer
// value replacing the one waiting; a key whose write is on its way holds the next one until that write lands, then sends
// only the newest. Leaving the page (`pagehide`) sends whatever still waits. A refusal is kept with the draft it refused,
// so the next surface opened on the key puts it back under the caret with the reason; one that lands with no surface
// open on its key is also said as a receipt, through the sink its caller handed over (`api.notify.queue` takes it as it
// is). A sandbox switch drops what waits for the sandbox being left rather than send it to the next one.

/** Where a key's write stands, with the value it carries; none once the last write landed. */
export type HeldWrite<T> =
    | { readonly state: `waiting`; readonly draft: T }
    | { readonly state: `saving`; readonly draft: T }
    /** Refused, with what refused it; kept, draft and all, until the key's next change or until it is dropped. */
    | { readonly state: `failed`; readonly draft: T; readonly error: Error };

/** What a held write is sent with, read when it is sent: nothing here may lean on the surface that handed it over. */
export interface HeldWriteOptions<T> {
    /** Writes the value whole; throws to be refused. */
    readonly write: (value: T) => Promise<void>;
    /** The app's own sentence for a refusal ("Couldn't save the name"); the refusal's own message is its detail. */
    readonly failed: () => string;
    /** Says a refusal that landed with no surface open on its key; absent, it waits for the next surface alone. */
    readonly receipt?: ((receipt: Receipt) => void) | undefined;
}

interface Slot {
    // The newest value not yet sent, with what sends it.
    next: { readonly value: unknown; readonly options: HeldWriteOptions<unknown> } | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
    // A write is on its way; the change after it waits for it to land. Set and cleared synchronously.
    busy: boolean;
    // The send under way, which a flush made while it runs resolves with.
    sending: Promise<void>;
    // Whether the sandbox is still the one this slot was opened in.
    readonly same: () => boolean;
    // The records of the sandbox it was opened in, so a write landing after a switch writes nowhere anyone reads.
    readonly records: Map<string, HeldWrite<unknown>>;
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
// What each key's write came to, for the surfaces drawing it.
const records = sandboxShallowRef(() => shallowReactive(new Map<string, HeldWrite<unknown>>()));
// allow(module-state): how many surfaces show each key now, so a refusal is said where somebody is looking or as a receipt.
const watching = new Map<string, number>();

const slotOf = (key: string): Slot => {
    const open = slots.value.get(key);
    if (open !== undefined) {
        return open;
    }
    const slot: Slot = { next: undefined, timer: undefined, busy: false, sending: Promise.resolve(), same: sandboxScopeGuard(), records: records.value };
    slots.value.set(key, slot);
    return slot;
};

// A refusal nobody is looking at is said where they are; one a surface shows is said there alone.
const sayRefused = (key: string, options: HeldWriteOptions<unknown>, error: Error): void => {
    if ((watching.get(key) ?? 0) > 0) {
        return;
    }
    const title = options.failed();
    options.receipt?.({ tone: `problem`, title, detail: error.message.length === 0 || error.message === title ? undefined : error.message });
};

// Sends the newest value, then whatever arrived while it was on its way and is past its own delay. A refusal is kept only
// when nothing newer waits: every write is the thing whole, so the newer one carries the refused change too.
const drain = async (key: string, slot: Slot): Promise<void> => {
    slot.busy = true;
    try {
        while (slot.next !== undefined && slot.timer === undefined && slot.same()) {
            const { value, options } = slot.next;
            slot.next = undefined;
            slot.records.set(key, { state: `saving`, draft: value });
            try {
                await options.write(value);
                if (slot.next === undefined) {
                    slot.records.delete(key);
                }
            } catch (caught) {
                if (slot.next === undefined && slot.same()) {
                    // A throw of something that is not an Error is kept as one, its text the message.
                    const error = caught instanceof Error ? caught : new Error(messageOr(caught, String(caught)));
                    slot.records.set(key, { state: `failed`, draft: value, error });
                    sayRefused(key, options, error);
                }
            }
        }
    } finally {
        slot.busy = false;
    }
};

// Ends the slot's wait now; the write is asked for before this returns, unless one is on its way, which takes it up.
const send = (key: string, slot: Slot): Promise<void> => {
    clearTimeout(slot.timer);
    slot.timer = undefined;
    if (!slot.busy) {
        slot.sending = drain(key, slot);
    }
    return slot.sending;
};

/** Holds `value` for `key`, written through `options.write` once `delayMs` pass with no newer value for the key. */
export const holdWrite = <T>(key: string, value: T, options: HeldWriteOptions<T>, delayMs: number): void => {
    const slot = slotOf(key);
    // SAFETY: a slot carries one key's values, and each is handed back only to the options it was held with.
    slot.next = { value, options: options as HeldWriteOptions<unknown> };
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => void send(key, slot), delayMs);
    slot.records.set(key, { state: `waiting`, draft: value });
};

/** Sends what waits under `key` (or under every key) now; resolves once it, and anything queued behind it, has landed. */
export const sendHeldWrite = async (key?: string): Promise<void> => {
    const open = [...slots.value].filter(([at, slot]) => (key === undefined || at === key) && (slot.timer !== undefined || slot.busy));
    await Promise.all(open.map(([at, slot]) => send(at, slot)));
};

/** Drops what waits under `key` unsent, and a refusal kept there: what it would write is going away. One on its way still lands. */
export const dropHeldWrite = (key: string): void => {
    const slot = slots.value.get(key);
    if (slot !== undefined) {
        clearTimeout(slot.timer);
        slot.timer = undefined;
        slot.next = undefined;
    }
    if (records.value.get(key)?.state !== `saving`) {
        records.value.delete(key);
    }
};

/** Where the write under `key` stands, read reactively; undefined once the last one landed. */
export const heldWriteOf = <T>(key: string): HeldWrite<T> | undefined => {
    const record = records.value.get(key);
    // SAFETY: a key's records carry the values its surfaces held for it, which are of the type they read it back as.
    return record as HeldWrite<T> | undefined;
};

/**
 * A surface shows `key` for as long as the effect scope it is called in lives (a component's setup): a refusal that lands
 * meanwhile is its to show, not a receipt's. Outside a scope it watches nothing.
 */
export const watchHeldWrite = (key: () => string | undefined): void => {
    if (getCurrentScope() === undefined) {
        return;
    }
    let shown: string | undefined;
    const show = (next: string | undefined): void => {
        if (shown !== undefined) {
            const left = (watching.get(shown) ?? 1) - 1;
            if (left > 0) {
                watching.set(shown, left);
            } else {
                watching.delete(shown);
            }
        }
        shown = next;
        if (next !== undefined) {
            watching.set(next, (watching.get(next) ?? 0) + 1);
        }
    };
    watch(key, show, { immediate: true });
    onScopeDispose(() => show(undefined));
};

// Leaving the page: what still waits goes now, since no timer outlives the page to send it.
globalThis.window?.addEventListener(`pagehide`, () => void sendHeldWrite());
