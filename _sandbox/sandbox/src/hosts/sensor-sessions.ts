import { randomBytes } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnStarter } from "../seams/turn-starter.js";
import { deliverWake } from "../seams/wake-delivery.js";
import type { JsonFile } from "../store/json-file.js";
import { type AnyDocument, type DocumentUnit, type Ledger, openDocument, openLedger } from "../store/open-document.js";

// What a listening session (audio/listening.ts) and a watching session (camera/watching.ts) have in common: their ids and
// clocks, and the wake that continues the conversation that started one.

// Runs `run` after `ms`, answering its cancel.
export type SessionTimer = (ms: number, run: () => void) => () => void;

export const realTimer: SessionTimer = (ms, run) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return () => clearTimeout(handle);
};

export const iso = (ms: number): string => new Date(ms).toISOString();

export const sessionIdOf = (kind: "listen" | "watch", now: number): string => `${kind}-${now.toString(36)}-${randomBytes(2).toString("hex")}`;

/** Resolves once `work` settled, after `ms` at the latest. */
export const settledWithin = (timer: SessionTimer, work: Promise<unknown>, ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
        const cancel = timer(ms, resolve);
        const done = (): void => {
            cancel();
            resolve();
        };
        void work.then(done, done);
    });

interface WatchedSessions<Session, Live> {
    readonly list: () => Promise<Session[]>;
    readonly live: () => Live[];
    readonly subscribe: (listener: () => void) => () => void;
}

/**
 * Every session and every source heard, or camera open, now: once as it starts, then again after each change, until `signal` ends it. A
 * burst of changes while a frame is being read is one frame.
 */
export async function* sessionWatchFrames<Session, Live>(
    { list, live, subscribe }: WatchedSessions<Session, Live>,
    signal: AbortSignal | undefined,
): AsyncGenerator<{ sessions: Session[]; live: Live[] }> {
    let dirty = true;
    let wake: (() => void) | undefined;
    const unsubscribe = subscribe(() => {
        dirty = true;
        wake?.();
    });
    // Released on the abort too: a consumer that stopped reading leaves this suspended at `yield`, where `finally` waits.
    const stop = (): void => {
        unsubscribe();
        wake?.();
    };
    signal?.addEventListener("abort", stop, { once: true });
    try {
        for (;;) {
            if (signal?.aborted === true) {
                return;
            }
            if (dirty) {
                dirty = false;
                yield { sessions: await list(), live: live() };
                continue;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    } finally {
        signal?.removeEventListener("abort", stop);
        unsubscribe();
    }
}

export interface WakeAsk {
    readonly conversationId: string;
    readonly prompt: string;
    // The outside-content source the prompt carries (`audio:<ref>`, `camera:<ref>`).
    readonly outside: string;
    // One per heard segment or kept frame, so a delivery made twice is met with the first one's receipt.
    readonly messageId: string;
}

export type Wake = (ask: WakeAsk) => Promise<string>;

export interface WakeServices {
    // The turn the conversation's own routing would take (conversations' `conversationProfile`); undefined for one gone.
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    readonly turns: Pick<TurnStarter, "say">;
}

/**
 * Continues the conversation through the one door for the sandbox's own words (seams/wake-delivery.ts): into its live
 * turn, a turn of its own, or queued; never into an archived one, which only a person's words reopen. Answers what
 * became of it, for the session's own record.
 */
export const wakeConversation = async (services: WakeServices, source: "listening" | "watching", ask: WakeAsk): Promise<string> => {
    const profile = services.profileOf(ask.conversationId);
    if (profile === undefined) {
        return `the conversation ${ask.conversationId} that started this session no longer exists, so nobody was woken.`;
    }
    const receipt = await deliverWake({ turns: services.turns }, { ...ask, voice: "sandbox", source, profile });
    if ("invalid" in receipt) {
        return `the wake could not be delivered: ${receipt.invalid}`;
    }
    if ("why" in receipt) {
        return `the conversation ${ask.conversationId} took nothing: ${receipt.why}`;
    }
    return `continued the conversation ${ask.conversationId} (${receipt.delivered}).`;
};

const SESSION_ID = /^[a-z0-9-]{1,64}$/u;
// Keep recent session handles alive so file-memo and keptLines incremental JSONL reads avoid re-parsing every poll.
const HANDLE_CACHE_MAX = 256;
const READ_AT_ONCE = 16;

const cachedHandle = <V>(cache: Map<string, V>, id: string, create: () => V): V => {
    const held = cache.get(id);
    if (held !== undefined) {
        cache.delete(id);
        cache.set(id, held);
        return held;
    }
    const made = create();
    cache.set(id, made);
    if (cache.size > HANDLE_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
            cache.delete(oldest);
        }
    }
    return made;
};

/** The sessions' folders under a records folder: each one's `session.json` and its events, a line each in `eventsFile`.
 * Ids are the contract's `[a-z0-9-]`, so one never names a path outside. */
export const sessionFolders = <Session extends { readonly id: string }, Doc extends AnyDocument<"object" | "record", false>, Events extends AnyDocument<"entries", false>>(
    root: string,
    kind: "listening" | "watching",
    documents: { readonly session: Doc; readonly events: Events; readonly eventsFile: string },
) => {
    const dirOf = (id: string): string => {
        if (!SESSION_ID.test(id)) {
            throw new Error(`"${id}" is not a ${kind} session's id`);
        }
        return join(root, id);
    };
    const eventsPath = (id: string): string => join(dirOf(id), documents.eventsFile);
    const records = new Map<string, JsonFile<Session | null>>();
    const ledgers = new Map<string, Ledger<DocumentUnit<Events>>>();
    const record = (id: string) =>
        cachedHandle(records, id, () => openDocument<Doc, Session | null>(documents.session, join(dirOf(id), "session.json"), { fallback: () => null }));
    const ledger = (id: string) => cachedHandle(ledgers, id, () => openLedger(documents.events, eventsPath(id), { cap: "never", keepParsed: true }));
    const readSession = async (id: string): Promise<Session | undefined> => (SESSION_ID.test(id) ? ((await record(id).read()) ?? undefined) : undefined);
    return {
        dirOf,
        eventsPath,
        readSession,
        writeSession: async (session: Session): Promise<void> => {
            await record(session.id).update(() => session);
        },
        // Every session on record, in no order; a folder whose record cannot be read is left out.
        sessions: async (): Promise<Session[]> => {
            const names = (await readdir(root).catch(undefinedIfMissing)) ?? [];
            const found: Session[] = [];
            await mapPool(names, READ_AT_ONCE, async (name) => {
                const session = await readSession(name);
                if (session !== undefined) {
                    found.push(session);
                }
            });
            return found;
        },
        append: async (id: string, event: DocumentUnit<Events>): Promise<void> => {
            await ledger(id).append(event);
        },
        // Oldest first.
        events: (id: string): Promise<DocumentUnit<Events>[]> => ledger(id).read(),
        removeSession: async (id: string): Promise<void> => {
            records.delete(id);
            ledgers.delete(id);
            await rm(dirOf(id), { recursive: true, force: true });
        },
    };
};
