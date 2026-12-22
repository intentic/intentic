import type { WaStore } from "./store.js";

// A chat's messages from before this device was linked, or from past what the store holds: asked of the phone on
// demand, counting back from the oldest one stored. The answer comes as an ordinary history event, so what is asked
// here only waits for one that names its chat.

// How long a read waits for the phone to answer a request for older messages; the phone must be online to answer.
const HISTORY_WAIT_MS = 20_000;
// WhatsApp serves at most this many messages per on-demand history request.
const HISTORY_PAGE_MAX = 50;
const EXHAUSTED = "history_exhausted:";

// How a history read went: the store already held enough, the phone sent older messages (or had none), the phone did
// not answer in time, or there was no message to count back from.
export type HistoryFetch = "stored" | "answered" | "timeout" | "no-anchor";

// The one call of baileys' socket this makes.
export interface HistorySource {
    readonly fetchMessageHistory: (
        count: number,
        oldest: { readonly remoteJid: string; readonly id: string; readonly fromMe: boolean },
        oldestTimestampMs: number,
    ) => Promise<string>;
}

export interface OlderMessages {
    // Asks the phone for what the store lacks of the chat's last `limit` messages, and waits for its answer. `source`
    // is read only when the phone has to be asked, and throws when there is no connection to ask it over.
    readonly ensure: (source: () => HistorySource, chat: string, limit: number) => Promise<HistoryFetch>;
    // A history event has been stored, bringing or naming these chats.
    readonly arrived: (chats: Iterable<string>) => void;
}

export const createOlderMessages = (store: WaStore): OlderMessages => {
    // Callers waiting for the phone's answer, by chat.
    const waiters = new Map<string, Set<() => void>>();

    // Resolves once the phone's answer lands for this chat; false after `HISTORY_WAIT_MS` without one.
    const answerFor = (chat: string): Promise<boolean> =>
        new Promise<boolean>((resolve) => {
            const waiting = waiters.get(chat) ?? new Set<() => void>();
            waiters.set(chat, waiting);
            const timer = setTimeout(() => {
                waiting.delete(done);
                resolve(false);
            }, HISTORY_WAIT_MS);
            function done(): void {
                clearTimeout(timer);
                waiting.delete(done);
                resolve(true);
            }
            waiting.add(done);
        });

    return {
        ensure: async (source, chat, limit) => {
            const before = store.countIn(chat);
            if (before >= limit || store.meta(`${EXHAUSTED}${chat}`) !== undefined) {
                return "stored";
            }
            const anchor = store.oldest(chat);
            if (anchor === undefined) {
                return "no-anchor";
            }
            const answered = answerFor(chat);
            // The proto field is oldestMsgTimestampMs: milliseconds, whatever Baileys' README example passes.
            await source().fetchMessageHistory(
                Math.min(HISTORY_PAGE_MAX, limit - before),
                { remoteJid: chat, id: anchor.id, fromMe: anchor.fromMe },
                anchor.ts * 1_000,
            );
            if (!(await answered)) {
                return "timeout";
            }
            // The phone answered with nothing older: this chat's start is already stored, so never ask for it again.
            if (store.countIn(chat) === before) {
                store.setMeta(`${EXHAUSTED}${chat}`, String(Date.now()));
            }
            return "answered";
        },
        arrived: (chats) => {
            for (const chat of chats) {
                for (const wake of waiters.get(chat) ?? []) {
                    wake();
                }
            }
        },
    };
};
