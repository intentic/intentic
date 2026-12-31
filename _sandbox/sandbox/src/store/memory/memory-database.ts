import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync, type Session, type StatementSync } from "node:sqlite";
import { errorMessage } from "@intentic/base/errors";
import { IN_MEMORY, immediateTransaction } from "@intentic/base/sqlite";
import { siblingModule, workerCalls } from "@intentic/base/worker-calls";
import type { Logger } from "pino";
import { damagedAside, keptFile, loadImage, readImage, writeCopy, type Written } from "./kept-file.js";

/* A DATABASE THE MAIN LOOP READS AND WRITES IN MEMORY, AND A THREAD OF ITS OWN PUTS ON DISK (2026-12-31). On its file it
   ran on the daemon's one loop, so every commit could wait for the disk and everything waited with it: under disk
   pressure a pause of up to five seconds. Its callers keep synchronous statements and transactions; the disk is waited
   for only by whoever asks to (`flushed`).

   What is written is recorded by SQLite's session extension and handed over as one changeset, in order. While the thread
   works on one, everything written meanwhile gathers in the next, so a slow disk costs one larger write and never a
   growing queue. Memory is always the newer of the two, so whatever goes wrong with the file is put right from it: a
   write that failed is tried again, a thread that died is started again and the file written whole, and a file SQLite
   calls damaged is set aside and made again.

   A changeset holds rows of tables with a primary key, and no schema change: the file is brought to its schema before it
   is loaded. */

export type StoreAsk =
    | { readonly do: "write"; readonly changes: Uint8Array }
    | { readonly do: "level"; readonly image: Uint8Array; readonly aside: string | undefined }
    | { readonly do: "copy"; readonly image: Uint8Array; readonly to: string }
    | { readonly do: "read"; readonly from: string };

export interface StoreThread {
    readonly path: string;
    // One Int32, set once the process is ending and the main loop writes the file itself (KeptFile's `superseded`).
    readonly ended: SharedArrayBuffer;
}

export interface MemoryDatabase {
    // In memory. A write through any of its statements is put on disk, inside `transaction` or not.
    readonly db: DatabaseSync;
    readonly transaction: <T>(work: () => T) => T;
    // Resolves once everything written before the call is in the file, at once when nothing is owed. Rejects when the disk
    // refuses it, as the write itself would have: it stays in memory and is tried again until it is taken.
    readonly flushed: () => Promise<void>;
    // Runs `work` and answers once what it wrote is in the file, at once when it wrote nothing: whatever else is owed is
    // not waited for. Where the disk refuses, its answer stands, since what it wrote is in memory and still being tried.
    readonly flushedAfter: <T>(work: () => Promise<T>) => Promise<T>;
    // A consistent standalone copy at `path`, where nothing may stand yet.
    readonly copyTo: (path: string) => Promise<void>;
    // Another database file, serialized, read off the main loop.
    readonly imageOf: (path: string) => Promise<Uint8Array>;
    // Waits for what is owed, then lets the thread and the memory go.
    readonly close: () => Promise<void>;
}

export interface MemoryDatabaseOptions {
    readonly logger: Pick<Logger, "info" | "warn" | "error">;
    // Each write the disk took: how long it was waited for.
    readonly wrote?: (ms: number, bytes: number) => void;
    // The file was found damaged while running, set aside under this name and made again from memory.
    readonly damaged?: (aside: string, reason: string) => void;
    // The store thread's module; a suite names one that fails.
    readonly module?: URL;
}

interface Waiter {
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
}

// What is on its way to the file: a changeset, or everything memory holds.
interface Batch {
    readonly ask: Extract<StoreAsk, { readonly do: "write" | "level" }>;
    readonly waiters: Waiter[];
}

// How a batch reaches the file, and what else is asked of whoever has the disk.
interface Hand {
    readonly put: (ask: Batch["ask"]) => Promise<Written>;
    readonly copy: (image: Uint8Array, to: string) => Promise<void>;
    readonly read: (from: string) => Promise<Uint8Array>;
    readonly close: () => Promise<void>;
}

// A thread that ends this often with nothing written in between is not started again.
const DEATHS_IN_A_ROW = 3;
const RETRY_FIRST_MS = 250;
const RETRY_LAST_MS = 10_000;
// Said once per write that takes this long: no stall names the disk any more, since nothing stands still for it.
const SLOW_MS = 5_000;

const onThread = (thread: StoreThread, module: URL): Hand => {
    const calls = workerCalls<StoreAsk>(module, thread);
    return {
        put: async (ask) => await calls.call<Written>(ask),
        copy: async (image, to) => await calls.call({ do: "copy", image, to }),
        read: async (from) => await calls.call<Uint8Array>({ do: "read", from }),
        close: calls.close,
    };
};

// The way back when no thread will run: each write waits for the disk on the main loop, as it did before there was one.
const onMainLoop = (path: string): Hand => {
    const file = keptFile(path);
    return {
        put: async (ask) => (ask.do === "write" ? file.write(ask.changes) : file.level(ask.image, ask.aside)),
        copy: async (image, to) => writeCopy(image, to),
        read: async (from) => readImage(from),
        close: async () => file.close(),
    };
};

// A statement that can write nothing, so running one owes the disk nothing. Anything else is taken to have written, which
// costs an empty changeset when it had not.
const READS = /^\s*(?:SELECT|EXPLAIN)\b/iu;

// The same statement, `touched` told each time it runs.
const telling = (statement: StatementSync, touched: () => void): StatementSync => {
    for (const name of ["run", "get", "all", "iterate"] as const) {
        const ran = statement[name].bind(statement) as (...values: unknown[]) => unknown;
        Object.defineProperty(statement, name, {
            value: (...values: unknown[]): unknown => {
                touched();
                return ran(...values);
            },
        });
    }
    return statement;
};

// The same database, `touched` told of every statement that may write, whoever prepared it.
const watched = (db: DatabaseSync, touched: () => void): DatabaseSync => {
    const [prepare, exec] = [db.prepare.bind(db), db.exec.bind(db)];
    db.prepare = (sql, options) => (READS.test(sql) ? prepare(sql, options) : telling(prepare(sql, options), touched));
    db.exec = (sql) => {
        touched();
        exec(sql);
    };
    return db;
};

// Tables whose rows a changeset would leave out: SQLite records only those with a primary key.
const unrecorded = (db: DatabaseSync): readonly string[] =>
    db
        .prepare(
            "SELECT name FROM pragma_table_list AS listed WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' AND NOT EXISTS (SELECT 1 FROM pragma_table_info(listed.name) WHERE pk > 0)",
        )
        .all()
        .map((row) => String(row["name"]));

/** Takes over `file`, an open database brought to its schema, and closes it. Throws, `file` left open, when it cannot be loaded. */
export const memoryDatabase = (file: DatabaseSync, path: string, options: MemoryDatabaseOptions): MemoryDatabase => {
    const { logger, wrote, damaged, module = siblingModule(import.meta, "kept-file-worker") } = options;
    const left = unrecorded(file);
    if (left.length > 0) {
        throw new Error(`no primary key on ${left.join(", ")}, so what is written there could not be put on disk`);
    }
    const memory = new DatabaseSync(IN_MEMORY);
    loadImage(memory, file.serialize());
    memory.exec("PRAGMA foreign_keys = ON");
    let session: Session = memory.createSession();
    file.close();

    const ended = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    let hand = onThread({ path, ended }, module);
    let threaded = true;
    let deaths = 0;

    // Whether the work one `flushedAfter` runs, and whatever that started, has written.
    const working = new AsyncLocalStorage<{ wrote: boolean }>();
    // Whether anything may have been written since the batch under way was taken, and who waits for that.
    let owed = false;
    let waiting: Waiter[] = [];
    let batch: Batch | undefined;
    // The disk refused the batch: since when, and the next try.
    let refusedSince: number | undefined;
    let tries = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const startSession = (): void => {
        session.close();
        session = memory.createSession();
    };

    // Everything memory holds, which stands for the batch under way and whatever was written since.
    const whole = (aside?: string): Batch => {
        const waiters = [...(batch?.waiters ?? []), ...waiting];
        const image = memory.serialize();
        startSession();
        [owed, waiting] = [false, []];
        return { ask: { do: "level", image, aside }, waiters };
    };

    const refused = (reason: string): void => {
        const error = new Error(reason);
        for (const waiter of [...(batch?.waiters.splice(0) ?? []), ...waiting.splice(0)]) {
            waiter.reject(error);
        }
        if (refusedSince === undefined) {
            refusedSince = Date.now();
            logger.error({ path, reason }, "store: the disk refused a write; it is kept in memory and tried again until it is taken");
        }
        retry = setTimeout(put, Math.min(RETRY_FIRST_MS * 2 ** tries, RETRY_LAST_MS));
        retry.unref();
        tries += 1;
    };

    const taken = (since: number, { ask, waiters }: Batch): void => {
        batch = undefined;
        [deaths, tries] = [0, 0];
        wrote?.(Date.now() - since, ask.do === "write" ? ask.changes.byteLength : ask.image.byteLength);
        if (refusedSince !== undefined) {
            logger.info({ path, refusedMs: Date.now() - refusedSince }, "store: the disk takes writes again, and nothing was lost");
            refusedSince = undefined;
        }
        for (const waiter of waiters) {
            waiter.resolve();
        }
        next();
    };

    const died = (error: unknown): void => {
        if (!threaded) {
            refused(errorMessage(error));
            return;
        }
        deaths += 1;
        if (deaths < DEATHS_IN_A_ROW) {
            logger.warn({ err: error, path, deaths }, "store: the thread that writes the database ended; it is started again and the file written whole");
        } else {
            void hand.close();
            [hand, threaded] = [onMainLoop(path), false];
            logger.error({ err: error, path }, "store: the thread that writes the database cannot be kept running, so the main loop writes it, as before there was one");
        }
        batch = whole();
        put();
    };

    const settle = (sent: Batch, since: number, written: Written): void => {
        if (!written.ok) {
            // Set aside once; a file made new that is damaged again is the disk's doing, and waits like any refusal.
            if (written.damaged && (sent.ask.do === "write" || sent.ask.aside === undefined)) {
                const aside = damagedAside(path, Date.now());
                logger.error({ path, aside, reason: written.reason }, "store: the database file is damaged; it is set aside and made again from memory");
                damaged?.(aside, written.reason);
                batch = whole(aside);
                put();
                return;
            }
            refused(written.reason);
            return;
        }
        if (written.astray) {
            logger.warn({ path }, "store: the database file was not as this daemon left it; it is written whole from memory");
            batch = whole();
            put();
            return;
        }
        taken(since, sent);
    };

    // Puts the batch under way on disk. One at a time: only its own answer, or the retry it armed, calls this again.
    const put = (): void => {
        clearTimeout(retry);
        retry = undefined;
        const sent = batch;
        if (sent === undefined) {
            return;
        }
        const since = Date.now();
        const slow = setTimeout(() => {
            logger.warn({ path, waitedMs: SLOW_MS }, "store: the disk is taking its time over a write; the daemon goes on, and answers that depend on it wait");
        }, SLOW_MS);
        slow.unref();
        void hand
            .put(sent.ask)
            .finally(() => clearTimeout(slow))
            .then((written) => settle(sent, since, written), died)
            // Nothing above is expected to throw; if it does, the batch is still owed and is tried again.
            .catch((error: unknown) => refused(errorMessage(error)));
    };

    // Hands over what was written since the last batch, once that one is on disk.
    const next = (): void => {
        if (batch !== undefined || !owed || !memory.isOpen || memory.isTransaction) {
            return;
        }
        const changes = session.changeset();
        startSession();
        const waiters = waiting;
        [owed, waiting] = [false, []];
        if (changes.byteLength === 0) {
            for (const waiter of waiters) {
                waiter.resolve();
            }
            return;
        }
        batch = { ask: { do: "write", changes }, waiters };
        put();
    };

    // Everything one run of the loop writes goes together: the hand-over waits for the end of the current microtask.
    let scheduled = false;
    const db = watched(memory, () => {
        const work = working.getStore();
        if (work !== undefined) {
            work.wrote = true;
        }
        owed = true;
        if (!scheduled) {
            scheduled = true;
            queueMicrotask(() => {
                scheduled = false;
                next();
            });
        }
    });

    // The last writes of a process that ends without waiting for them (a crash it chose, a stop whose time ran out).
    const lastWrites = (): void => {
        if (batch === undefined && !owed) {
            return;
        }
        Atomics.store(new Int32Array(ended), 0, 1);
        const kept = keptFile(path);
        const written = kept.level(memory.serialize());
        kept.close();
        if (!written.ok) {
            logger.error({ path, reason: written.reason }, "store: the last writes before the exit could not be put on disk");
        }
    };
    process.on("exit", lastWrites);

    const flushed = async (): Promise<void> => {
        if (batch === undefined && !owed) {
            return;
        }
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        (owed ? waiting : (batch?.waiters ?? waiting)).push({ resolve, reject });
        // Somebody waits for a disk that refused: ask it now rather than when the next try is due.
        if (retry !== undefined) {
            put();
        }
        await promise;
    };

    return {
        db,
        transaction: (work) => immediateTransaction(db, work),
        flushed,
        flushedAfter: async (work) => {
            const traced = { wrote: false };
            const answer = await working.run(traced, work);
            if (traced.wrote) {
                await flushed().catch(() => undefined);
            }
            return answer;
        },
        copyTo: async (to) => await hand.copy(memory.serialize(), to),
        imageOf: async (from) => await hand.read(from),
        close: async () => {
            try {
                await flushed();
            } finally {
                clearTimeout(retry);
                process.off("exit", lastWrites);
                memory.close();
                await hand.close();
            }
        },
    };
};
