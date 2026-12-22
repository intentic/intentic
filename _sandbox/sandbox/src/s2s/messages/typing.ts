import { S2S_TYPING_EVERY_MS, S2S_TYPING_SHOWN_MS } from "@intentic/sandbox-contract/schemas/s2s";
import type { CallContact } from "../calls/call-client.js";
import type { ContactRow } from "../contacts/contacts-store.js";

// WHO IS WRITING, both ways (2026-12-22), in memory alone. Here: which contacts said somebody there is writing to this
// sandbox, each forgotten when it says they stopped, when a message from it lands, or ten seconds after it last said so.
// There: a contact is told while a person here writes to it, over the calls door, since the outbox keeps and retries what
// it is given and this is worth nothing a moment later. Said at most every few seconds however fast somebody types, one
// call at a time, and a contact that does not answer is left alone for a while: one asleep or offline is not knocked on
// with every keystroke, and one from before typing for an hour.

// A call that has not come back by now would arrive after the news.
const TELL_MS = 5_000;
const QUIET_MS = 60_000;
const TOO_OLD_QUIET_MS = 60 * 60 * 1000;
// How early a repeat may go: the editor says it again on the same beat, and its clock is not this one.
const EARLY_MS = 500;

export interface Typing {
    /** A contact said somebody there is writing, or stopped. */
    readonly heard: (contact: string, on: boolean) => void;
    /** The contacts somebody is writing at now. */
    readonly writing: () => readonly string[];
    /** Tells a contact somebody here is writing to it, or stopped; never waited for. */
    readonly tell: (row: ContactRow, on: boolean) => void;
    /** A message went to the contact, which ends the writing over there by itself. */
    readonly sent: (contact: string) => void;
}

export interface TypingDeps {
    readonly call: CallContact;
    readonly now: () => number;
    // Told when who is writing changed, for the page's push.
    readonly changed: () => void;
}

// What one contact was last told, and until when it is left alone.
interface Told {
    on: boolean;
    at: number;
    quietUntil: number;
    // A call is out; what to say once it is back, when that moved meanwhile.
    out: boolean;
    next: boolean | undefined;
}

export const createTyping = (deps: TypingDeps): Typing => {
    const writing = new Map<string, ReturnType<typeof setTimeout>>();
    const told = new Map<string, Told>();

    const stopped = (contact: string): void => {
        clearTimeout(writing.get(contact));
        if (writing.delete(contact)) {
            deps.changed();
        }
    };
    const heard = (contact: string, on: boolean): void => {
        if (!on) {
            stopped(contact);
            return;
        }
        const held = writing.get(contact);
        clearTimeout(held);
        const lapse = setTimeout(stopped, S2S_TYPING_SHOWN_MS, contact);
        lapse.unref();
        writing.set(contact, lapse);
        if (held === undefined) {
            deps.changed();
        }
    };

    const say = async (row: ContactRow, state: Told, on: boolean): Promise<void> => {
        Object.assign(state, { on, at: deps.now(), out: true, next: undefined });
        const answer = await deps.call(row, "chat.typing", { on }, AbortSignal.timeout(TELL_MS));
        state.out = false;
        if (!answer.ok) {
            state.on = false;
            state.quietUntil = deps.now() + (answer.code === "unknown_kind" ? TOO_OLD_QUIET_MS : QUIET_MS);
            return;
        }
        if (state.next !== undefined && state.next !== state.on) {
            await say(row, state, state.next);
        }
    };

    const tell = (row: ContactRow, on: boolean): void => {
        const state = told.get(row.id) ?? { on: false, at: 0, quietUntil: 0, out: false, next: undefined };
        told.set(row.id, state);
        const now = deps.now();
        if (row.state !== "accepted" || row.theirGrants?.message === false || now < state.quietUntil) {
            return;
        }
        if (state.out) {
            state.next = on;
            return;
        }
        // Nothing new to say: still writing and said so moments ago, or still not.
        if (on ? state.on && now - state.at < S2S_TYPING_EVERY_MS - EARLY_MS : !state.on) {
            return;
        }
        void say(row, state, on);
    };

    return {
        heard,
        writing: () => [...writing.keys()],
        tell,
        sent: (contact) => {
            const state = told.get(contact);
            if (state !== undefined) {
                state.on = false;
                state.next = undefined;
            }
        },
    };
};
