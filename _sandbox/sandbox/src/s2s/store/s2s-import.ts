import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { AtRestSealer } from "../../store/encryption/at-rest.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { defineStep, type StepContext } from "../../store/evolution/state-steps.js";
import { openDocument } from "../../store/open-document.js";
import { type OutboxEntry, OutboxEntrySchema, s2sOutboxDocument } from "../messages/outbox-entry.js";
import { sqliteOutboxRows } from "../messages/outbox-rows.js";
import { putImportedThread, s2sThreadsDocument, type StoredFile, type ThreadRecord } from "../messages/threads-store.js";
import { s2sSeenIdsDocument } from "../seen-ids.js";
import { openS2sDb, type S2sDb, s2sDbPath } from "./s2s-db.js";

// MOVING THE MESSAGES INTO s2s.db (docs/architecture/messages.md, "Storage"): builds before it kept the threads, the
// outbox and the ids taken as plain files (`s2s-threads/`, `s2s-outbox/`, `s2s/seen-ids.jsonl`), and the files of
// messages and waiting sends beside them (`s2s-files/`, `s2s-outbox-staged/`). Two boot steps move them, each under the
// journal, so a rolled-back build gets back exactly the files it knew:
// - `s2s-into-database` deletes nothing: its effect inserts every thread, entry and id it finds (as they stand once every
//   earlier step is planned: the old drops' step files into the threads), sealed, each message with its files read from
//   where they are, an insert of what is already held changing nothing, then writes a marker naming each file it moved by
//   its digest. A boot cut off halfway finds the files still there and moves them again.
// - `s2s-files-leftovers`, on a later boot, once the marker names every file still there, deletes them and the files
//   beside them, the marker last, so a boot cut off halfway finds the marker still naming what is left.
// The two cannot be one step: a step's deletions are applied before any effect runs.

// Spelled where they are joined, as every /history path is, so the state table's coverage test sees them built.
const filesRootOf = (historyRoot: string): string => join(historyRoot, "s2s-files");
const stagedRootOf = (historyRoot: string): string => join(historyRoot, "s2s-outbox-staged");

// Written by the move's effect once every row is in: each file it moved, by its history-relative path, with the digest
// of what it read, so the leftovers go only when every file still there is one it moved as it stands. A rollback of the
// move removes it again.
const ImportedSchema = z.object({ moved: z.record(z.string(), z.string()) });
export const s2sImportedDocument = defineDocument({
    root: "history",
    path: "s2s/imported-files.json",
    // Only names and digests, for the leftovers step of this volume; a target moves its own.
    portability: "derived",
    schema: ImportedSchema,
});
export const importedMarkerOf = (historyRoot: string): string => join(historyRoot, s2sImportedDocument.path);

const ENTRY_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/u;
const ownName = (name: string): boolean => name !== "" && !/[/\\\0]/u.test(name) && name !== "." && name !== "..";

// What the move found: each file's path and its text, as the plan read it.
interface Found {
    readonly threads: ReadonlyMap<string, string>;
    readonly outbox: ReadonlyMap<string, string>;
    readonly seen: string | undefined;
}

// The JSON files of a directory that read as `schema` says: one that does not is left where it is, never deleted unmoved.
const jsonFiles = async ({ list, read }: Pick<StepContext, "list" | "read">, dir: string, schema: z.ZodType): Promise<Map<string, string>> => {
    const found = new Map<string, string>();
    for (const name of (await list(dir)).filter((each) => each.endsWith(".json"))) {
        const text = await read(join(dir, name));
        if (text !== undefined && schema.safeParse(parseJsonOr(text, undefined)).success) {
            found.set(join(dir, name), text);
        }
    }
    return found;
};

const findOld = async (history: string, context: Pick<StepContext, "list" | "read">): Promise<Found> => ({
    threads: await jsonFiles(context, join(history, s2sThreadsDocument.path), s2sThreadsDocument.schema),
    outbox: await jsonFiles(context, join(history, s2sOutboxDocument.path), OutboxEntrySchema),
    seen: await context.read(join(history, s2sSeenIdsDocument.path)),
});

// Each file found, by its path relative to the history root, with the digest of its text.
const digestsOf = (historyRoot: string, found: Found): Map<string, string> => {
    const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
    const files = new Map([...found.threads, ...found.outbox].map(([path, text]) => [relative(historyRoot, path), digest(text)]));
    if (found.seen !== undefined) {
        files.set(s2sSeenIdsDocument.path, digest(found.seen));
    }
    return files;
};

// What the marker says was moved: nothing when there is no marker or it does not read.
const movedOf = (text: string | undefined): Readonly<Record<string, string>> => ImportedSchema.safeParse(parseJsonOr(text ?? "", undefined)).data?.moved ?? {};

// Whether every file found is one the marker says was moved, as it stands now.
const allMoved = (found: ReadonlyMap<string, string>, moved: Readonly<Record<string, string>>): boolean => [...found].every(([path, digest]) => moved[path] === digest);

const idOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1, -".json".length);

// A file kept beside a message or a waiting send, read whole; none when it is gone or its name is no file name.
const readKept = async (root: string, owner: string, name: string): Promise<StoredFile | undefined> => {
    if (!ENTRY_ID.test(owner) || !ownName(name)) {
        return undefined;
    }
    // allow(silent-catch): a file removed by hand leaves its message without it, as the old store answered it.
    const bytes = await readFile(join(root, owner, name)).catch(() => undefined);
    return bytes === undefined ? undefined : { name, bytes };
};

const importThreads = async (store: S2sDb, sealer: AtRestSealer, history: string, threads: Found["threads"]): Promise<void> => {
    for (const [path, text] of threads) {
        const parsed = s2sThreadsDocument.schema.safeParse(parseJsonOr(text, undefined));
        if (!parsed.success) {
            continue;
        }
        const record: ThreadRecord = { ...parsed.data, id: idOf(path) };
        const files = new Map<string, StoredFile[]>();
        for (const message of record.messages) {
            const kept = await Promise.all(message.attachments.map(async (meta) => readKept(filesRootOf(history), message.id, meta.name)));
            files.set(message.id, kept.flatMap((file) => file ?? []));
        }
        putImportedThread(store, sealer, record, (message) => files.get(message) ?? []);
    }
};

const importOutbox = async (store: S2sDb, history: string, outbox: Found["outbox"]): Promise<void> => {
    const rows = sqliteOutboxRows(store);
    for (const [path, text] of outbox) {
        const parsed = OutboxEntrySchema.safeParse(parseJsonOr(text, undefined));
        const entry: OutboxEntry | undefined = parsed.success ? { ...parsed.data, id: idOf(path) } : undefined;
        if (entry === undefined || (await rows.read(entry.id)) !== undefined) {
            continue;
        }
        const kept = await Promise.all((entry.staged ?? []).map(async (name) => readKept(stagedRootOf(history), entry.id, name)));
        await rows.insert(entry, kept.flatMap((file) => file ?? []));
    }
};

const importSeen = (store: S2sDb, text: string | undefined): void => {
    const insert = store.db.prepare("INSERT OR IGNORE INTO seen (id, at) VALUES (?, ?)");
    for (const line of (text ?? "").split("\n").filter((each) => each.trim() !== "")) {
        const parsed = s2sSeenIdsDocument.schema.safeParse(parseJsonOr(line, undefined));
        if (parsed.success) {
            insert.run(parsed.data.id, parsed.data.at);
        }
    }
};

// The move's effect: every row in, sealed, then the marker naming what it moved.
const importInto = async (historyRoot: string, found: Found): Promise<void> => {
    const store = openS2sDb(historyRoot);
    try {
        const sealer = await store.sealer();
        await importThreads(store, sealer, historyRoot, found.threads);
        await importOutbox(store, historyRoot, found.outbox);
        importSeen(store, found.seen);
        const moved = Object.fromEntries(digestsOf(historyRoot, found));
        await openDocument(s2sImportedDocument, importedMarkerOf(historyRoot), { fallback: () => ({ moved: {} }) }).update(() => ({ moved }));
    } finally {
        store.db.close();
    }
};

export const s2sIntoDatabaseStep = defineStep({
    id: "s2s-into-database",
    describe: "moves the Messages threads, the outbox and the envelope ids taken into s2s.db, sealed under the at-rest key",
    plan: async ({ roots, list, read }) => {
        const history = roots.history;
        const found = await findOld(history, { list, read });
        const digests = digestsOf(history, found);
        if (digests.size === 0 || allMoved(digests, movedOf(await read(importedMarkerOf(history))))) {
            return undefined;
        }
        const database = s2sDbPath(history);
        return {
            changes: [`copies ${found.threads.size} thread(s), ${found.outbox.size} outbox entr(ies) and the envelope ids taken into s2s.db`],
            writes: new Map(),
            touches: [database, `${database}-wal`, `${database}-shm`, importedMarkerOf(history)],
            effect: async () => importInto(history, found),
        };
    },
});

// Every file under a directory, as the plan sees the volume.
const filesUnder = async ({ list, kind }: Pick<StepContext, "list" | "kind">, dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const name of await list(dir)) {
        const path = join(dir, name);
        found.push(...((await kind(path)) === "directory" ? await filesUnder({ list, kind }, path) : [path]));
    }
    return found;
};

export const s2sFilesLeftoversStep = defineStep({
    id: "s2s-files-leftovers",
    describe: "removes the Messages files s2s.db already holds sealed",
    plan: async ({ roots, list, read, kind }) => {
        const history = roots.history;
        const marker = importedMarkerOf(history);
        const text = await read(marker);
        const found = await findOld(history, { list, read });
        // Not before a move has finished on an earlier boot, nor while a file is there it did not move as it stands: the
        // move's effect, planned after this, reads them.
        if (text === undefined || !allMoved(digestsOf(history, found), movedOf(text))) {
            return undefined;
        }
        const files = [
            ...found.threads.keys(),
            ...found.outbox.keys(),
            ...(found.seen === undefined ? [] : [join(history, s2sSeenIdsDocument.path)]),
            ...(await filesUnder({ list, kind }, filesRootOf(history))),
            ...(await filesUnder({ list, kind }, stagedRootOf(history))),
        ];
        return {
            changes: [`removes ${files.length} file(s) of threads, messages and waiting sends that s2s.db holds sealed`],
            // The marker last: a boot cut off before the end still finds it naming what is left.
            writes: new Map<string, string | undefined>([...files, marker].map((path) => [path, undefined])),
        };
    },
});
