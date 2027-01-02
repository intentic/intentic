import { mkdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage, isMissing, undefinedIfMissing } from "@intentic/base/errors";
import { renameOver, stagingOf, writeFileAtomicSync } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { type TranscriptRow, TranscriptRowSchema } from "@intentic/sandbox-contract/events/transcript";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { z } from "zod";

// A CONVERSATION ON THIS COMPUTER, AS IT IS KEPT: one JSON file each under the reader's own home
// (`~/.intentic/host-agents/conversations/<id>.json`), holding the card's facts and every settled row. The harness
// keeps its own session beside its own sign-in (`sessionId` names it); this file is what the chat draws when the
// conversation is opened again, and what remains if the harness has let that session go.
//
// Kept whole and small on purpose: a sandbox's daemon keeps a compressed record log, a conversations database and a
// run journal because many agents and many readers share it. Here one reader's conversations are written when a turn
// ends, by the one process that runs them.

const StoredStatusSchema = z.enum([`idle`, `stopped`, `error`, `interrupted`]);

// A row another build wrote in a shape this one no longer reads is left out rather than failing the whole record.
const parseRows = (raw: readonly unknown[]): TranscriptRow[] => {
    const parsed: TranscriptRow[] = [];
    for (const row of raw) {
        const result = TranscriptRowSchema.safeParse(row);
        if (result.success) {
            parsed.push(result.data);
        }
    }
    return parsed;
};

const rowsSchema = z.array(z.unknown()).transform(parseRows);

const StoredHeaderFields = {
    v: z.literal(1),
    id: z.string().refine(isConversationId),
    // The folder it works in, as the window that opened it was granted it: the real path on this side.
    folder: z.string().min(1),
    title: z.string().optional(),
    // The harness it runs on, by id (harnesses.ts).
    provider: z.string().min(1),
    model: z.string().optional(),
    effort: z.string().optional(),
    // The harness's own session behind the last turn.
    sessionId: z.string().optional(),
    // The reader wants to be asked before each of its calls. Absent, they run without a card (2026-12-30; until then a
    // conversation asked unless its record said `autoApprove`, which is no longer read).
    asks: z.literal(true).optional(),
    status: StoredStatusSchema,
    failure: z.string().optional(),
    // Its kind (the contract's failure codes), where the turn's last frame named one.
    failureCode: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    seenAt: z.number().optional(),
    archivedAt: z.number().optional(),
    turns: z.number().int().nonnegative(),
    toolUses: z.number().int().nonnegative(),
    inputTokens: z.number().optional(),
    outputTokens: z.number().optional(),
    contextTokens: z.number().optional(),
    contextWindow: z.number().optional(),
};

const StoredHeaderSchema = z.object({
    ...StoredHeaderFields,
    rows: z.array(z.unknown()),
});

export const StoredConversationSchema = z.object({
    ...StoredHeaderFields,
    rows: rowsSchema,
});
export type StoredConversation = z.infer<typeof StoredConversationSchema>;

// A loaded conversation whose rows have not been read yet keeps them unvalidated until something opens its transcript
// or settles another turn onto it, so startup never parses every historical row of every conversation on disk.
export type StoredRecord = StoredConversation | (Omit<StoredConversation, `rows`> & { readonly rawRows: readonly unknown[] });

const parsedCache = new WeakMap<readonly unknown[], readonly TranscriptRow[]>();

/** The validated transcript rows of a stored conversation, parsed on first read and cached per raw array. */
export const rowsOf = (record: StoredRecord): readonly TranscriptRow[] => {
    if (`rows` in record) {
        return record.rows;
    }
    let parsed = parsedCache.get(record.rawRows);
    if (parsed === undefined) {
        parsed = parseRows(record.rawRows);
        parsedCache.set(record.rawRows, parsed);
    }
    return parsed;
};

/** The same conversation carrying validated `rows`, dropping any unparsed raw rows. */
export const withRows = (record: StoredRecord, rows: TranscriptRow[]): StoredConversation => {
    if (`rows` in record) {
        return { ...record, rows };
    }
    const { rawRows: _raw, ...meta } = record;
    return { ...meta, rows };
};

const serialize = (record: StoredRecord): string => {
    if (`rows` in record) {
        return `${JSON.stringify(record)}\n`;
    }
    const { rawRows, ...meta } = record;
    return `${JSON.stringify({ ...meta, rows: rawRows })}\n`;
};

export interface ConversationStore {
    // Every record that reads, newest first. One that does not parse is left where it is and skipped.
    readonly load: () => Promise<StoredRecord[]>;
    readonly save: (conversation: StoredRecord) => Promise<void>;
    // The same write, finished before it returns: for a process on its way out, which waits for nothing.
    readonly saveNow: (conversation: StoredRecord) => void;
    readonly remove: (id: string) => Promise<void>;
}

interface Waiter {
    readonly number: number;
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
}

export const conversationStore = (home: string, log: (line: string) => void): ConversationStore => {
    const dir = join(home, `conversations`);
    const fileOf = (id: string): string => join(dir, `${id}.json`);
    // Owner-only: a transcript holds whatever the reader and the agent said and read.
    const MODE = 0o600;
    // Each conversation's newest write, by number. A turn keeps its record several times in a moment (opened, its
    // session known, settled) and writes for the same conversation coalesce into one serialized lane, so superseded
    // snapshots never stage or rename over a newer one.
    const newest = new Map<string, number>();
    const pending = new Map<string, { readonly number: number; readonly record: StoredRecord }>();
    const waiters = new Map<string, Waiter[]>();
    const draining = new Map<string, Promise<void>>();
    let dirReady = false;
    let makingDir: Promise<void> | undefined;

    const numbered = (id: string): number => {
        const number = (newest.get(id) ?? 0) + 1;
        newest.set(id, number);
        return number;
    };

    const ensureDir = async (): Promise<void> => {
        if (dirReady) {
            return;
        }
        makingDir ??= mkdir(dir, { recursive: true })
            .then(() => {
                dirReady = true;
            })
            .finally(() => {
                makingDir = undefined;
            });
        await makingDir;
    };

    const writeStaged = async (staged: string, payload: string): Promise<void> => {
        await ensureDir();
        try {
            await writeFile(staged, payload, { mode: MODE });
        } catch (error) {
            if (!isMissing(error)) {
                throw error;
            }
            dirReady = false;
            await ensureDir();
            await writeFile(staged, payload, { mode: MODE });
        }
    };

    const settleWaiters = (id: string, upTo: number, error?: Error): void => {
        const list = waiters.get(id);
        if (list === undefined) {
            return;
        }
        const remaining: Waiter[] = [];
        for (const waiter of list) {
            if (waiter.number <= upTo) {
                if (error === undefined) {
                    waiter.resolve();
                } else {
                    waiter.reject(error);
                }
            } else {
                remaining.push(waiter);
            }
        }
        if (remaining.length === 0) {
            waiters.delete(id);
        } else {
            waiters.set(id, remaining);
        }
    };

    const writeOne = async (id: string, next: { readonly number: number; readonly record: StoredRecord }): Promise<void> => {
        if (newest.get(id) !== next.number) {
            if (!pending.has(id)) {
                settleWaiters(id, next.number);
            }
            return;
        }
        const staged = stagingOf(fileOf(id));
        try {
            await writeStaged(staged, serialize(next.record));
            if (newest.get(id) === next.number) {
                await renameOver(staged, fileOf(id));
                settleWaiters(id, next.number);
                return;
            }
            await rm(staged, { force: true });
            if (!pending.has(id)) {
                settleWaiters(id, next.number);
            }
        } catch (error) {
            await rm(staged, { force: true }).catch(() => undefined);
            settleWaiters(id, next.number, error instanceof Error ? error : new Error(errorMessage(error)));
        }
    };

    const drain = async (id: string): Promise<void> => {
        // Yield one microtask so a synchronous burst of saves to the same conversation coalesces before writing.
        await Promise.resolve();
        try {
            while (pending.has(id)) {
                const next = pending.get(id);
                pending.delete(id);
                if (next !== undefined) {
                    await writeOne(id, next);
                }
            }
            // Any waiter whose save was superseded by `remove` or `saveNow` before draining started.
            settleWaiters(id, newest.get(id) ?? 0);
        } finally {
            draining.delete(id);
            if (pending.has(id)) {
                draining.set(id, drain(id));
            }
        }
    };

    return {
        load: async () => {
            const names = await readdir(dir).catch(undefinedIfMissing);
            const read = await Promise.all(
                (names ?? [])
                    .filter((name) => name.endsWith(`.json`))
                    .map(async (name) => {
                        const text = await readFile(join(dir, name), `utf8`).catch(undefinedIfMissing);
                        const parsed = StoredHeaderSchema.safeParse(text === undefined ? undefined : parseJsonOr(text, undefined));
                        if (!parsed.success) {
                            if (text !== undefined) {
                                log(`skipping ${name}: not a conversation this build reads`);
                            }
                            return [];
                        }
                        const { rows, ...meta } = parsed.data;
                        const record: StoredRecord = rows.length === 0 ? { ...meta, rows: [] } : { ...meta, rawRows: rows };
                        return [record];
                    }),
            );
            return read.flat().toSorted((a, b) => b.updatedAt - a.updatedAt);
        },
        save: (conversation) => {
            const { id } = conversation;
            const number = numbered(id);
            pending.set(id, { number, record: conversation });
            const done = new Promise<void>((resolve, reject) => {
                let list = waiters.get(id);
                if (list === undefined) {
                    list = [];
                    waiters.set(id, list);
                }
                list.push({ number, resolve, reject });
            });
            if (!draining.has(id)) {
                draining.set(id, drain(id));
            }
            return done;
        },
        saveNow: (conversation) => {
            const number = numbered(conversation.id);
            pending.delete(conversation.id);
            if (!dirReady) {
                mkdirSync(dir, { recursive: true });
                dirReady = true;
            }
            try {
                writeFileAtomicSync(fileOf(conversation.id), serialize(conversation), MODE);
            } catch (error) {
                if (!isMissing(error)) {
                    throw error;
                }
                mkdirSync(dir, { recursive: true });
                writeFileAtomicSync(fileOf(conversation.id), serialize(conversation), MODE);
            }
            settleWaiters(conversation.id, number);
        },
        // Every write still on its way lets go of its own (a newer one was asked for), and one already landing is waited
        // for, so a write behind the last change can never put the file back after it is gone.
        remove: async (id) => {
            const number = numbered(id);
            pending.delete(id);
            const active = draining.get(id);
            if (active !== undefined) {
                await active;
            }
            settleWaiters(id, number);
            await rm(fileOf(id), { force: true });
            if (newest.get(id) === number && !pending.has(id) && !draining.has(id)) {
                newest.delete(id);
            }
        },
    };
};
