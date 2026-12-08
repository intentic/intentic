import { createHash } from "node:crypto";
import { createBackoff, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { type AgentApi, AgentApiError, type AgentApiOptions, createAgentApi, ERROR_CODES, keyRejected, POLL_HOLD_S, type UpdatesPage } from "./api.js";

// One agent (one API key, one card) as the gateway holds it: its long poll, where that poll stands, and who it may write
// to. An agent may only ever write to the WhatsApp account that created it, and learns that account's id from the
// first message it gets, so the id, the poll's offset and the owner's profile name are written down and survive a
// restart. WhatsApp keeps an agent's updates 30 days and a poll does not consume them, so a gateway that was down (a
// restart, a hosted sandbox asleep) picks up from its offset and loses nothing.

// Backoff after a failed poll (a network blip, a 5xx, a 429), doubling to the cap.
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
// WhatsApp lets one poll per agent stand: a newer one replaces it with a 409. One is this sandbox testing the key it was
// just given; this many in a row is another program holding the same key.
const CONFLICTS_FATAL = 4;
// A first connection reads everything WhatsApp kept for the agent (up to 30 days) so nothing written while the card
// was being set up is lost, and answers only what is this recent: the owner saying hello before pasting the key.
export const FIRST_RUN_GRACE_MS = 10 * 60_000;
// What is older than this when it arrives is not answered: it is history, kept as context, not a question still open.
// Everything newer is, so a hosted sandbox that slept through a message answers it when it wakes.
export const STALE_AFTER_MS = 24 * 60 * 60_000;

// Fatal: the same key cannot succeed again; the message names what to fix.
export class FatalAgentError extends Error {}

const KEY_REJECTED =
    "WhatsApp rejected the API key: it was regenerated, the agent was removed, or WhatsApp was reinstalled on the phone. Open the agent's chat → Chat info → API key, and paste the key it shows now on the card.";
const SHARED_KEY =
    "Another program is reading this agent's messages with the same API key (WhatsApp lets one read at a time). Give this sandbox an agent of its own: Settings → Agents → Add agent.";

// What is written down per agent, keyed by a fingerprint of its key (never the key itself): a new key starts afresh,
// since an offset only means something on the agent it came from.
export const AgentRecordSchema = z.object({
    offset: z.string(),
    agentId: z.string().optional(),
    // `user:<id>` of the agent's creator, the only account it may write to, as the last message from them named it.
    creator: z.string().optional(),
    creatorName: z.string().optional(),
    // When the owner last wrote (ms), so the CLI writes through the agent they used last.
    heardAt: z.number().optional(),
});
export type AgentRecord = z.infer<typeof AgentRecordSchema>;
export const AgentRecordsSchema = z.record(z.string(), AgentRecordSchema);
export type AgentRecords = z.infer<typeof AgentRecordsSchema>;

// The slice of the extension api's JSON document the records live in (`ctx.api.document`).
export interface RecordsDocument {
    readonly read: () => Promise<AgentRecords>;
    readonly update: (change: (current: AgentRecords) => AgentRecords) => Promise<AgentRecords>;
}

export const fingerprintOf = (apiKey: string): string => createHash("sha256").update(apiKey).digest("hex").slice(0, 24);

export interface AgentConnection {
    // The card's id: the channel its messages arrive on and the one a delivery names.
    readonly slotId: string;
    readonly api: AgentApi;
    readonly agentId: () => string | undefined;
    // Where the agent may write: its creator, once a message from them has said who that is.
    readonly creator: () => string | undefined;
    readonly creatorName: () => string | undefined;
    readonly heardAt: () => number | undefined;
    // Messages sent before this (ms) are read for context and not answered.
    readonly answersFrom: () => number;
    readonly alive: () => boolean;
    // Starts the poll loop. `onPage` gets every page in order; `onFatal` fires once, after the connection is closed;
    // `onRetry` on every failed poll the loop waits out, the only trace an agent that has stopped hearing leaves.
    readonly listen: (onPage: (page: UpdatesPage) => void, onFatal: (error: Error) => void, onRetry: (error: Error, waitMs: number) => void) => void;
    readonly close: () => void;
    // The card was removed or given another key: closed, and its record dropped.
    readonly forget: () => Promise<void>;
}

export interface OpenOptions {
    readonly slotId: string;
    readonly apiKey: string;
    readonly records: RecordsDocument;
    readonly now?: () => number;
    readonly api?: AgentApiOptions;
    readonly onSaveError?: (error: Error) => void;
}

const fatalOf = (error: Error): FatalAgentError | undefined => (error instanceof AgentApiError && keyRejected(error) ? new FatalAgentError(KEY_REJECTED) : undefined);

// What one failed poll comes to: the end of the connection, or a wait before the next try. `conflicts` counts the 409s
// in a row so far, this one included.
export const pollFailure = (error: Error, conflicts: number, rungMs: number): { readonly fatal: FatalAgentError } | { readonly waitMs: number } => {
    const fatal = fatalOf(error) ?? (conflicts >= CONFLICTS_FATAL ? new FatalAgentError(SHARED_KEY) : undefined);
    if (fatal !== undefined) {
        return { fatal };
    }
    return { waitMs: error instanceof AgentApiError && error.retryAfterMs !== undefined ? Math.max(error.retryAfterMs, rungMs) : rungMs };
};

const isReplaced = (error: Error): boolean => error instanceof AgentApiError && error.status === 409 && error.code === ERROR_CODES.pollReplaced;

// What the connection keeps about its agent in memory and in the records document: the poll's offset, the agent's id,
// and its creator's id and name.
const agentMemory = (records: RecordsDocument, fingerprint: string, stored: AgentRecord | undefined, now: () => number, onSaveError: (error: Error) => void) => {
    let record = stored;
    let offset = stored?.offset ?? "0";
    const save = (change: Partial<AgentRecord>): void => {
        record = { ...record, ...change, offset };
        const written = record;
        void records.update((current) => ({ ...current, [fingerprint]: written })).catch(onSaveError);
    };
    return {
        record: (): AgentRecord | undefined => record,
        offset: (): string => offset,
        save,
        // What one page teaches: where the next poll starts, the agent's id, and the creator's id and name from their
        // newest message. Written down before the page is handed on.
        learn: (page: UpdatesPage): void => {
            offset = page.nextOffset;
            const latest = page.messages.at(-1);
            const creator = latest?.from ?? record?.creator;
            const creatorName = (creator === undefined ? undefined : page.names.get(creator)) ?? record?.creatorName;
            let change: Partial<AgentRecord> = {};
            if (page.agentId !== undefined) {
                change = { ...change, agentId: page.agentId };
            }
            if (creator !== undefined) {
                change = { ...change, creator };
            }
            if (creatorName !== undefined) {
                change = { ...change, creatorName };
            }
            if (latest !== undefined) {
                change = { ...change, heardAt: now() };
            }
            save(change);
        },
    };
};
type AgentMemory = ReturnType<typeof agentMemory>;

interface LoopDeps {
    readonly api: AgentApi;
    readonly memory: AgentMemory;
    readonly signal: AbortSignal;
    readonly closed: () => boolean;
    readonly close: () => void;
}

// The long poll, one at a time, from wherever the last page left it, until the connection closes or a failure is fatal.
const pollLoop = async (deps: LoopDeps, first: UpdatesPage | undefined, handlers: Parameters<AgentConnection["listen"]>): Promise<void> => {
    const [onPage, onFatal, onRetry] = handlers;
    const ladder = createBackoff({ floorMs: RETRY_MIN_MS, capMs: RETRY_MAX_MS });
    let conflicts = 0;
    const take = (page: UpdatesPage | undefined): void => {
        if (page !== undefined) {
            deps.memory.learn(page);
            onPage(page);
        }
    };
    take(first);
    // allow(product-polling): GET /updates is a long poll WhatsApp holds open until a message comes, and the Agent
    // Platform offers no webhook; a sleep here is only error backoff.
    for (;;) {
        // `closed` flips from close() on another task's turn, hence a re-read each pass.
        if (deps.closed()) {
            return;
        }
        try {
            take(await deps.api.updates({ offset: deps.memory.offset(), timeout: POLL_HOLD_S, signal: deps.signal }));
            ladder.reset();
            conflicts = 0;
        } catch (thrown) {
            if (deps.closed()) {
                return;
            }
            const error = thrown instanceof Error ? thrown : new Error(errorMessage(thrown));
            conflicts = isReplaced(error) ? conflicts + 1 : 0;
            const outcome = pollFailure(error, conflicts, ladder.next());
            if ("fatal" in outcome) {
                deps.close();
                onFatal(outcome.fatal);
                return;
            }
            onRetry(error, outcome.waitMs);
            await sleep(outcome.waitMs, { signal: deps.signal });
        }
    }
};

export const openAgentConnection = async (options: OpenOptions): Promise<AgentConnection> => {
    const { slotId, records } = options;
    const now = options.now ?? Date.now;
    const fingerprint = fingerprintOf(options.apiKey);
    const api = createAgentApi(options.apiKey, options.api);
    const stored = (await records.read())[fingerprint];
    const memory = agentMemory(records, fingerprint, stored, now, options.onSaveError ?? (() => {}));
    // Never polled with this key: read from the start of what WhatsApp kept, answering only the last few minutes of it.
    const firstRun = stored === undefined;
    const openedAt = now();

    // The key is checked before the connection counts as open: a poll that returns at once, so a wrong key fails the
    // connect with the sentence that fixes it rather than a card that reads connected.
    const first = await api.updates({ offset: memory.offset(), timeout: 0 }).catch((thrown: Error) => {
        throw fatalOf(thrown) ?? thrown;
    });
    if (firstRun) {
        memory.save({});
    }

    // Aborts the poll in flight on close, so it cannot outlive its connection and replace the next one's (409).
    const aborter = new AbortController();
    let closed = false;
    const close = (): void => {
        closed = true;
        aborter.abort();
    };

    return {
        slotId,
        api,
        agentId: () => memory.record()?.agentId,
        creator: () => memory.record()?.creator,
        creatorName: () => memory.record()?.creatorName,
        heardAt: () => memory.record()?.heardAt,
        answersFrom: () => Math.max(now() - STALE_AFTER_MS, firstRun ? openedAt - FIRST_RUN_GRACE_MS : 0),
        alive: () => !closed,
        close,
        forget: async () => {
            close();
            await records.update((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== fingerprint)));
        },
        listen: (...handlers) => {
            void pollLoop({ api, memory, signal: aborter.signal, closed: () => closed, close }, first, handlers);
        },
    };
};
