import { readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import { syncDirectories } from "@intentic/base/fs";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { newRowId } from "@intentic/sandbox-contract/ids/row-ids";
import { conversationsRoot, conversationUnit, quarantinedUnits } from "../store/conversation-units.js";
import { recordBlobNames } from "./record/record-blob-names.js";
import { getBlob, hashOf, putBlob, sweepBlobs } from "./record/record-blobs.js";
import { type Converted, convertLegacy, framesByTurn, keptLines, type PutBlob } from "./record/record-convert.js";
import { appendLog, current, type FrameLines, frameOfRow, type LogIndex, openLog, readFrame, repairLog, writeLog } from "./record/record-log.js";
import { blobNamesIn, callsOf, keptLine, previewOf, wholeOf } from "./record/record-rows.js";
import {
    forwardIn,
    legacyPageRows,
    logPositioned,
    memoryPositioned,
    NO_POSITIONS,
    pageIn,
    type Positioned,
    rowOf,
    rowsAt,
    type TranscriptForward,
    type TranscriptForwardWindow,
    type TranscriptPage,
    type TranscriptWindow,
    withRowId,
} from "./record/record-pages.js";

// Read a page at a time (record/record-pages.ts); named here too, where every reader of the record already looks.
export { MAX_WINDOW_BYTES, type TranscriptPage, type TranscriptWindow, windowOf } from "./record/record-pages.js";

// One zstd log per conversation (sessions/record/record-log.ts), in its unit on the HISTORY volume, a frame appended per
// settled turn and made durable before the append resolves. Not the live path; a running turn is served from its frame
// log and lands here once it settles. `zstdcat` reads a record as the JSONL it holds.

// A record's name inside its conversation's directory, wherever that directory sits.
const RECORD_NAME = "transcript.jsonl.zst";

// Where one conversation's record lives; also what `agents show` names as the record's path.
export const transcriptFile = (historyRoot: string, conversationId: string): string => join(conversationUnit(historyRoot, conversationId), RECORD_NAME);

// The plain JSONL record this build converts from (record/record-migration.ts), read and converted until it is gone.
export const legacyTranscriptFile = (historyRoot: string, conversationId: string): string =>
    join(conversationUnit(historyRoot, conversationId), "transcript.jsonl");

// Ids are filename-safe by construction; a name that fails validation is never trusted into a path.

export interface TranscriptRecord {
    // Copies another record's first `keep` rows to start a branch; a `wx` write, a no-op if the file already exists.
    readonly fork: (conversationId: string, source: string, keep: number) => Promise<void>;
    // Appends one settled turn, creating the record on the first call.
    readonly append: (conversationId: string, messages: readonly TranscriptRow[]) => Promise<void>;
    // Returns the whole conversation, oldest first; empty means no record exists. Costs the whole conversation's
    // length, every out-of-line output read back; prefer `window` for a reader that only needs the tail.
    readonly read: (conversationId: string) => Promise<TranscriptRow[]>;
    // Every row as a page reads it (each output its start, each delegation its count), oldest first: for a reader of
    // what was said, which needs none of the out-of-line bytes.
    readonly rows: (conversationId: string) => Promise<TranscriptRow[]>;
    // Returns the tail of a conversation and where it sits; only the returned rows are parsed, so cost scales with the
    // window, not the conversation. A cursor is never an error: out-of-range values clamp instead of failing.
    readonly window: (conversationId: string, window: TranscriptWindow) => Promise<TranscriptPage>;
    // Everything from a reader's cursor to the end, when the record still runs through it (the row before `after` is
    // still `afterRow`) and the rest fits one page; undefined otherwise, and the reader is served the latest page.
    // Parses only the rows past the cursor.
    readonly forward: (conversationId: string, window: TranscriptForwardWindow) => Promise<TranscriptForward | undefined>;
    // Newest row back, for a reader looking for one thing rather than a span; rows are parsed one at a time, so a hit
    // near the tail costs the tail rather than the record.
    readonly findBack: (conversationId: string, match: (row: TranscriptRow) => boolean) => Promise<TranscriptRow | undefined>;
    // Record's byte size, undefined when no record exists; changes on every append or truncate, usable as a version
    // key.
    readonly size: (conversationId: string) => Promise<number | undefined>;
    // Number of stored rows, the index the next append and its checkpoint start at. Counts raw rows, not parsed
    // messages, so a dropped bad row cannot offset the count.
    readonly count: (conversationId: string) => Promise<number>;
    // Drops every message after `keep`, the only operation that shortens a record. Written via a temp file and rename
    // so a concurrent reader never sees a partial file; returns 0 if already short enough.
    readonly truncate: (conversationId: string, keep: number) => Promise<number>;
}

// A row written outside a run (a placed line, a notice, a fork's seed) is named as it is recorded, where it is made; a
// run's rows already carry the ids its live readers hold.
const minted = (row: TranscriptRow): TranscriptRow => (row.rowId === undefined ? { ...row, rowId: newRowId() } : row);

// A legacy record's lines, every non-empty one a row position, torn or not.
const legacyLines = async (path: string): Promise<string[] | undefined> => {
    const raw = await readFile(path, "utf8").catch(undefinedIfMissing);
    return raw === undefined ? undefined : raw.split("\n").filter((line) => line.length > 0);
};


// A record not yet converted reads as its legacy lines, whole; every read converts nothing.
const legacyReader =
    (historyRoot: string) =>
    async (conversationId: string): Promise<string[] | undefined> =>
        (await stat(transcriptFile(historyRoot, conversationId)).catch(undefinedIfMissing)) === undefined
            ? legacyLines(legacyTranscriptFile(historyRoot, conversationId))
            : undefined;

// A record's byte size, whichever format it is in (TranscriptRecord.size).
const recordSize =
    (historyRoot: string) =>
    async (conversationId: string): Promise<number | undefined> => {
        if (!isConversationId(conversationId)) {
            return undefined;
        }
        const info =
            (await stat(transcriptFile(historyRoot, conversationId)).catch(undefinedIfMissing)) ??
            (await stat(legacyTranscriptFile(historyRoot, conversationId)).catch(undefinedIfMissing));
        return info?.size;
    };

// Decoded frames kept across reads, least recently used dropped first past this many bytes of JSONL: the frames of some
// thirty conversations, where one dropped costs its next reader about a millisecond (1 at the median, 6 at the 95th
// percentile, over 182 frames of recent records).
const FRAMES_KEPT_BYTES = 16_000_000;
// Records whose index is kept, least recently read dropped first; one dropped costs a walk of its frame prefixes.
const INDEXES_KEPT = 256;
// How long a blob nothing names outlives its last naming: far above the time another process's append takes to land,
// the only write this record's own pins cannot see.
export const BLOB_GRACE_MS = 10 * 60_000;


export interface FileTranscriptRecord extends TranscriptRecord {
    // Puts a log the migration wrote at `prepared` in place of the conversation's legacy record, if that record is
    // still the one it was converted from; answers the adopted log's size, undefined when it did not (record-migration.ts).
    readonly adopt: (conversationId: string, prepared: string, converted: Converted) => Promise<number | undefined>;
    // Every line as stored, oldest first: each out-of-line output as the start it kept, each delegation as its blob's
    // name. What a scan for what a record mentions reads, never needing the outputs themselves.
    readonly stored: (conversationId: string) => Promise<string[]>;
    // Removes the blobs no record but those of `gone` names; answers how many went. Must not overlap the migration,
    // whose threads write blobs this record cannot see.
    readonly sweep: (gone: ReadonlySet<string>) => Promise<number>;
}

export const fileTranscriptRecord = (historyRoot: string): FileTranscriptRecord => {
    // One change at a time per conversation: an append, a truncate, a conversion, and the repair of a torn tail.
    const exclusive = keyedLock<string>();
    // Blobs a write is about to name, counted per write, and those a write named since the running sweep read the logs.
    const pinned = new Map<string, number>();
    const named = new Set<string>();
    // One sweep at a time: each starts by forgetting what was named before it read the logs.
    let sweeps: Promise<unknown> = Promise.resolve();
    // What each record named at the last sweep, so a record at rest is not decoded again (record/record-blob-names.ts).
    const recordNames = recordBlobNames();
    const indexes = new Map<string, LogIndex>();
    const frames = new Map<string, FrameLines>();
    let framesBytes = 0;

    const forget = (path: string): void => {
        indexes.delete(path);
        for (const held of [...frames.keys()].filter((key) => key.startsWith(`${path}\u0000`))) {
            framesBytes -= frames.get(held)?.bytes ?? 0;
            frames.delete(held);
        }
    };

    const remember = (path: string, index: LogIndex): LogIndex => {
        indexes.delete(path);
        indexes.set(path, index);
        const oldest = indexes.keys().next();
        if (indexes.size > INDEXES_KEPT && oldest.done !== true) {
            forget(oldest.value);
        }
        return index;
    };

    // The log's index, opened when nothing current is held; undefined when there is no log.
    const indexed = async (path: string): Promise<LogIndex | undefined> => {
        const known = indexes.get(path);
        if (known !== undefined && (await current(path, known))) {
            return remember(path, known);
        }
        forget(path);
        const opened = await openLog(path);
        return opened === undefined ? undefined : remember(path, opened);
    };

    const frameAt = async (path: string, index: LogIndex, frame: number): Promise<FrameLines | undefined> => {
        const at = index.frames[frame];
        if (at === undefined) {
            return undefined;
        }
        const key = `${path}\u0000${String(at.offset)}`;
        const held = frames.get(key);
        if (held !== undefined) {
            frames.delete(key);
            frames.set(key, held);
            return held;
        }
        const read = await readFrame(path, at);
        // Another reader may have decoded it meanwhile: its bytes are counted once.
        framesBytes += read.bytes - (frames.get(key)?.bytes ?? 0);
        frames.set(key, read);
        for (const [oldest, lines] of frames) {
            if (framesBytes <= FRAMES_KEPT_BYTES || oldest === key) {
                break;
            }
            framesBytes -= lines.bytes;
            frames.delete(oldest);
        }
        return read;
    };

    const linesOf = async (path: string, index: LogIndex, frame: number): Promise<string[]> => (await frameAt(path, index, frame))?.all() ?? [];

    const lineAt = async (path: string, index: LogIndex, row: number): Promise<string> => {
        const { frame, line } = frameOfRow(index, row);
        return (await frameAt(path, index, frame))?.line(line) ?? "";
    };

    const allLines = async (path: string, index: LogIndex): Promise<string[]> => {
        const all: string[] = [];
        for (let frame = 0; frame < index.frames.length; frame += 1) {
            // frames in order, each cached for the next read.
            all.push(...(await linesOf(path, index, frame)));
        }
        return all;
    };

    const get = (hash: string): Promise<string | undefined> => getBlob(historyRoot, hash);
    const whole = (stored: unknown): Promise<unknown> => wholeOf(stored, get);
    const calls = (stored: unknown): Promise<unknown> => callsOf(stored, get);

    // Runs a write that names blobs, each pinned from before it is looked for until the write has landed, then named
    // (see `sweep`); `put` stores one, `hold` pins one already stored.
    const naming = async <T>(write: (put: PutBlob, hold: (hashes: readonly string[]) => void) => Promise<T>): Promise<T> => {
        const held: string[] = [];
        const hold = (hashes: readonly string[]): void => {
            for (const hash of hashes) {
                held.push(hash);
                pinned.set(hash, (pinned.get(hash) ?? 0) + 1);
            }
        };
        try {
            return await write((text) => {
                hold([hashOf(text)]);
                return putBlob(historyRoot, text);
            }, hold);
        } finally {
            for (const hash of held) {
                const left = (pinned.get(hash) ?? 1) - 1;
                if (left === 0) {
                    pinned.delete(hash);
                } else {
                    pinned.set(hash, left);
                }
                named.add(hash);
            }
        }
    };

    // Must hold `exclusive` for the conversation. Converts a legacy record still there before anything changes it: the
    // migration's own step, taken here only for a record it has not reached yet.
    const convertHeld = async (conversationId: string, put: PutBlob): Promise<void> => {
        const legacy = legacyTranscriptFile(historyRoot, conversationId);
        const path = transcriptFile(historyRoot, conversationId);
        if ((await convertLegacy({ historyRoot, conversationId, legacy, target: path, put })) === undefined) {
            return;
        }
        await rm(legacy, { force: true });
        await syncDirectories([dirname(legacy)], { upTo: "/" });
        forget(path);
    };

    // What every change runs under: the conversation's lock, its legacy record converted and a torn tail cut first.
    const changing = <T>(conversationId: string, change: (path: string, index: LogIndex | undefined, put: PutBlob) => Promise<T>): Promise<T> =>
        naming((put) =>
            exclusive(conversationId, async () => {
                await convertHeld(conversationId, put);
                const path = transcriptFile(historyRoot, conversationId);
                const index = await indexed(path);
                return change(path, index === undefined ? undefined : remember(path, await repairLog(path, index)), put);
            }),
        );

    // The record's positions as a page reads them, none when there is no record. Row positions, the same ones `count`
    // and `truncate` use, so `from` addresses the message a rewind would.
    const positioned = async (conversationId: string): Promise<Positioned> => {
        if (!isConversationId(conversationId)) {
            return NO_POSITIONS;
        }
        const legacy = await legacyRead(conversationId);
        if (legacy !== undefined) {
            return memoryPositioned(await legacyPageRows(legacy));
        }
        const path = transcriptFile(historyRoot, conversationId);
        return logPositioned(await indexed(path), (index, at) => lineAt(path, index, at));
    };

    // Every line of the log at `path`, read past the frame cache, which a scan of every record would only empty.
    const scanned = async (path: string): Promise<string[]> => {
        const index = await openLog(path);
        const lines: string[] = [];
        for (const frame of index?.frames ?? []) {
            // frames in order.
            lines.push(...(await readFrame(path, frame)).all());
        }
        return lines;
    };

    const legacyRead = legacyReader(historyRoot);

    // Every write since the logs were read is named, and every write in flight pinned, so what the scan missed is
    // exactly what nothing will name; a plain record names no blob. A record the orphan sweep set aside names its blobs
    // too, until it is removed for good: moved back, it must find its tool outputs where it left them.
    const sweepOnce = async (gone: ReadonlySet<string>): Promise<number> => {
        named.clear();
        const referenced = new Set<string>();
        const live = ((await readdir(conversationsRoot(historyRoot), { withFileTypes: true }).catch(undefinedIfMissing)) ?? [])
            .filter((entry) => entry.isDirectory() && isConversationId(entry.name) && !gone.has(entry.name))
            .map((entry) => transcriptFile(historyRoot, entry.name));
        const setAside = (await quarantinedUnits(historyRoot)).map((dir) => join(dir, RECORD_NAME));
        const records = [...live, ...setAside];
        for (const record of records) {
            // one record at a time, an unchanged one from the last sweep's reading; the sweep is never waited on.
            for (const hash of await recordNames.namesOf(record)) {
                referenced.add(hash);
            }
        }
        recordNames.keepOnly(new Set(records));
        return sweepBlobs(historyRoot, referenced, (hash) => pinned.has(hash) || named.has(hash), Date.now(), BLOB_GRACE_MS);
    };

    return {
        adopt: (conversationId, prepared, converted) =>
            exclusive(conversationId, async () => {
                const legacy = legacyTranscriptFile(historyRoot, conversationId);
                const now = await stat(legacy).catch(undefinedIfMissing);
                if (now === undefined || now.size !== converted.size || now.mtimeMs !== converted.mtimeMs) {
                    await rm(prepared, { force: true });
                    return undefined;
                }
                const path = transcriptFile(historyRoot, conversationId);
                await rename(prepared, path);
                await syncDirectories([dirname(path)], { upTo: "/" });
                await rm(legacy, { force: true });
                await syncDirectories([dirname(legacy)], { upTo: "/" });
                forget(path);
                return (await stat(path)).size;
            }),
        fork: async (conversationId, source, keepRows) => {
            if (!isConversationId(conversationId) || !isConversationId(source) || keepRows <= 0) {
                return;
            }
            await naming((put, hold) =>
                exclusive(conversationId, async () => {
                    const path = transcriptFile(historyRoot, conversationId);
                    if ((await stat(path).catch(undefinedIfMissing)) !== undefined) {
                        return;
                    }
                    // Stored lines, so this keeps exactly the rows `count` and `truncate` would, and shares the source's blobs.
                    const sourcePath = transcriptFile(historyRoot, source);
                    const index = await indexed(sourcePath);
                    const lines =
                        index === undefined
                            ? await keptLines(((await legacyLines(legacyTranscriptFile(historyRoot, source))) ?? []).slice(0, keepRows), put)
                            : (await allLines(sourcePath, index)).slice(0, keepRows);
                    hold(lines.flatMap(blobNamesIn));
                    if (lines.length > 0) {
                        await writeLog(path, framesByTurn(lines));
                    }
                }),
            );
        },
        append: async (conversationId, messages) => {
            if (!isConversationId(conversationId) || messages.length === 0) {
                return;
            }
            await changing(conversationId, async (path, index, put) => {
                const kept = await Promise.all(messages.map((message) => keptLine(minted(message), put)));
                remember(path, await appendLog(path, index, kept));
            });
        },
        read: async (conversationId) => {
            if (!isConversationId(conversationId)) {
                return [];
            }
            const legacy = await legacyRead(conversationId);
            if (legacy !== undefined) {
                return rowsAt(legacy, (parsed) => parsed);
            }
            const path = transcriptFile(historyRoot, conversationId);
            const index = await indexed(path);
            return index === undefined ? [] : rowsAt(await allLines(path, index), whole);
        },
        rows: async (conversationId) => {
            if (!isConversationId(conversationId)) {
                return [];
            }
            const legacy = await legacyRead(conversationId);
            if (legacy !== undefined) {
                return rowsAt(legacy, previewOf);
            }
            const path = transcriptFile(historyRoot, conversationId);
            const index = await indexed(path);
            return index === undefined ? [] : rowsAt(await allLines(path, index), previewOf);
        },
        window: async (conversationId, window) => pageIn(await positioned(conversationId), window),
        // No record is an empty one: a reader at 0 has all of it.
        forward: async (conversationId, window) => forwardIn(await positioned(conversationId), window),
        findBack: async (conversationId, match) => {
            if (!isConversationId(conversationId)) {
                return undefined;
            }
            const legacy = await legacyRead(conversationId);
            const path = transcriptFile(historyRoot, conversationId);
            const index = legacy === undefined ? await indexed(path) : undefined;
            const count = legacy?.length ?? index?.rows ?? 0;
            for (let at = count - 1; at >= 0; at -= 1) {
                // newest first, and the first hit ends the search.
                const line = legacy === undefined ? await lineAt(path, index!, at) : (legacy[at] ?? "");
                const found = (await rowOf(line, calls)).map((row) => withRowId(row, at)).find(match);
                if (found !== undefined) {
                    return found;
                }
            }
            return undefined;
        },
        count: async (conversationId) => {
            if (!isConversationId(conversationId)) {
                return 0;
            }
            const legacy = await legacyRead(conversationId);
            return legacy?.length ?? (await indexed(transcriptFile(historyRoot, conversationId)))?.rows ?? 0;
        },
        size: recordSize(historyRoot),
        stored: async (conversationId) => {
            if (!isConversationId(conversationId)) {
                return [];
            }
            return (await legacyRead(conversationId)) ?? scanned(transcriptFile(historyRoot, conversationId));
        },
        sweep: (gone) => {
            const run = sweeps.then(() => sweepOnce(gone));
            // allow(silent-catch): this sweep's caller has its rejection from `run`; the chain only orders the next sweep.
            sweeps = run.catch(() => undefined);
            return run;
        },
        truncate: async (conversationId, keepRows) => {
            if (!isConversationId(conversationId)) {
                return 0;
            }
            return changing(conversationId, async (path, index) => {
                if (index === undefined || index.rows <= keepRows) {
                    return 0;
                }
                // Whole frames before the cut stay as they are; the frame it falls in keeps its first rows.
                const { frame, line } = frameOfRow(index, keepRows);
                const kept: string[][] = [];
                for (let at = 0; at < frame; at += 1) {
                    // frames in order.
                    kept.push(await linesOf(path, index, at));
                }
                kept.push((await linesOf(path, index, frame)).slice(0, line));
                await writeLog(path, kept);
                forget(path);
                return index.rows - keepRows;
            });
        },
    };
};
