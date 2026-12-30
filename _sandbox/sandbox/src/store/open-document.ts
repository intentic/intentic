import { createHash } from "node:crypto";
import { appendFile, type FileHandle, mkdir, open, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { queueOnFile, writeFileAtomic } from "@intentic/base/fs";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { z } from "zod";
import { type Conversion, convertDocument, type Granularity, isJsonObject } from "./evolution/conversions.js";
import type { DocumentSpec } from "./evolution/documents.js";
import { type EditableIdListStore, idListFile } from "./plain-files/id-list-file.js";
import { type JsonDir, jsonDir } from "./plain-files/json-dir.js";
import { absentKeys } from "./evolution/absent-keys.js";
import { type JsonEntriesOptions, type JsonFile, type JsonFileOptions, jsonEntries, jsonFile } from "./json-file.js";
import type { IdKeys } from "./evolution/passthrough.js";
import { objectParse } from "./manifest/unknown-keys.js";

// Every store opens its file through the document that describes it: the parse is the document's own schema, laid out
// by its granularity (the whole file, one entry of a list, one value of a record keyed by id, one file of a directory),
// and its conversions run on every read. What a store adds is only what the spec cannot say: its fallback, a mapping
// from the schema's value to the store's own, a file mode, and whether an unreadable file may be set aside. A file no
// document describes is a cache (`cacheFile`), which carries nothing across versions and says so. Every handle on one
// path shares that path's write queue (queueOnFile), so a store opens a handle wherever it needs one; none is memoized.

type Parse<T> = JsonFileOptions<T>["parse"];
type Report = Parameters<Parse<never>>[1];

// Any document, whatever its schema, history or layout.
export type AnyDocument<Layout extends Granularity = Granularity, Directory extends boolean = boolean> = DocumentSpec<
    z.ZodType,
    readonly Conversion[],
    readonly string[],
    Layout,
    Directory
>;

// One unit of the document as its schema reads it: the whole file, one entry, one record value, one directory file.
export type DocumentUnit<D> = D extends DocumentSpec<infer Schema> ? z.output<Schema> : never;

// The whole file as the document's layout makes it of that unit.
export type DocumentValue<D> =
    D extends DocumentSpec<infer Schema, readonly Conversion[], readonly string[], infer Layout>
        ? Layout extends "entries"
            ? z.output<Schema>[]
            : Layout extends "record"
              ? Record<string, z.output<Schema>>
              : z.output<Schema>
        : never;

export interface OpenOptions<V, T> {
    // Stands in for a file that is absent or this build cannot read; a function so no two reads share one instance.
    readonly fallback: () => NoInfer<T>;
    // The store's own value from the schema's, when the two differ (an optional field spelled for exact types, a
    // filter); undefined reads as unreadable. Absent, the schema's value is the store's.
    readonly read?: (value: V, report: Report) => T | undefined;
    // A reading more forgiving than the schema, for a file where one bad entry must not cost the rest (a members list
    // one malformed grant would otherwise empty): still answers the schema's own value, so the typecheck's claims about
    // the schema hold for what it returns. Absent, the schema reads the file.
    readonly lenient?: Parse<V>;
    // Report each key today's schema does not declare: a manifest a person edits, where a misspelled key would
    // otherwise be dropped in silence.
    readonly unknownKeys?: boolean;
    readonly mode?: number;
    // Refuse rather than set aside a write over content this build could not read: a file nothing can regrow.
    readonly onUnreadable?: "setAside" | "refuse";
    readonly atRestPurpose?: string;
}

// A record of the document's unit, keyed by id: one value this build cannot read makes the record unreadable, as a
// schema of the whole record would.
const recordParse =
    <D extends AnyDocument>(spec: D): Parse<DocumentValue<D>> =>
    (raw) => {
        if (!isJsonObject(raw)) {
            return undefined;
        }
        const values: Record<string, DocumentUnit<D>> = {};
        for (const [key, value] of Object.entries(raw)) {
            const parsed = spec.schema.safeParse(value);
            if (!parsed.success) {
                return undefined;
            }
            // SAFETY: parsed by the document's own schema, whose output is DocumentUnit<D> by definition.
            values[key] = parsed.data as DocumentUnit<D>;
        }
        // SAFETY: a record layout's value is exactly a record of its unit (DocumentValue).
        return values as DocumentValue<D>;
    };

// The schema that reads the whole file for a whole-file layout: the document's own, or a record of it.
const wholeParse = <D extends AnyDocument>(spec: D, unknownKeys: boolean): Parse<DocumentValue<D>> => {
    if (spec.granularity === "record") {
        return recordParse(spec);
    }
    if (unknownKeys && "shape" in spec.schema) {
        // SAFETY: a schema with a shape is a zod object, and an object layout's value is that object's output.
        const reporting = objectParse(spec.schema as z.ZodObject);
        // SAFETY: the same parse; its value is the document schema's own output (DocumentValue).
        return (raw, report) => reporting(raw, report) as DocumentValue<D> | undefined;
    }
    // SAFETY: an object layout's value is the document schema's own output (DocumentValue).
    return (raw) => spec.schema.safeParse(raw).data as DocumentValue<D> | undefined;
};

const layoutError = (spec: AnyDocument, wanted: string): Error =>
    new Error(`${spec.root}:${spec.path} is laid out as ${spec.directory ? "a directory" : spec.granularity}, not ${wanted}`);

// A document stored whole: one object, or a record of values keyed by id.
export const openDocument = <D extends AnyDocument<"object" | "record", false>, T = DocumentValue<D>>(
    spec: D,
    path: string,
    options: OpenOptions<DocumentValue<D>, T>,
): JsonFile<T> => {
    const { fallback, read, lenient, unknownKeys, ...writes } = options;
    // Checked again at runtime: a spec's layout types are only as literal as its definition spelled them.
    const layout: AnyDocument = spec;
    if (layout.directory || layout.granularity === "entries") {
        throw layoutError(spec, "a whole file");
    }
    const parse = lenient ?? wholeParse(spec, unknownKeys === true);
    const toStore = (value: DocumentValue<D>, report: Report): T | undefined => {
        if (read !== undefined) {
            return read(value, report);
        }
        // SAFETY: with no `read`, T is DocumentValue<D> itself (its default), the one type a store may then name.
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- T is a type parameter the default ties to this value; no single assertion can say so
        return value as unknown as T;
    };
    return jsonFile<T>(path, {
        ...writes,
        parse: (raw, report) => {
            const value = parse(raw, report);
            return value === undefined ? undefined : toStore(value, report);
        },
        fallback,
        document: spec,
        defaults: layout.sparse ? absentKeys(spec) : undefined,
    });
};

export interface EntriesOptions<U, E> {
    // The store's own entry from the schema's; undefined quarantines the entry like one the schema refuses.
    readonly read?: (entry: U, report: Report) => E | undefined;
    readonly mode?: number;
    readonly onUnreadable?: "setAside" | "refuse";
    // The keys that name an entry, `id` unless the entries use another (a workflow run's `runId`).
    readonly idKeys?: IdKeys;
    // Unreadable as a whole when any entry is, rather than skipping it and writing it back as it stands.
    readonly strict?: boolean;
}

// A document stored as a list, read one entry at a time.
export const openEntries = <D extends AnyDocument<"entries", false>, E = DocumentUnit<D>>(
    spec: D,
    path: string,
    options: EntriesOptions<DocumentUnit<D>, E> = {},
): JsonFile<E[]> => {
    const { read, ...rest } = options;
    if (spec.directory || spec.granularity !== "entries") {
        throw layoutError(spec, "a list of entries");
    }
    const entry: JsonEntriesOptions<E>["entry"] = (raw, report) => {
        const parsed = spec.schema.safeParse(raw);
        if (!parsed.success) {
            return undefined;
        }
        // SAFETY: parsed by the document's own schema, whose output is DocumentUnit<D>.
        const unit = parsed.data as DocumentUnit<D>;
        if (read !== undefined) {
            return read(unit, report);
        }
        // SAFETY: with no `read`, E is DocumentUnit<D> itself (its default).
        // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- E is a type parameter the default ties to this value; no single assertion can say so
        return unit as unknown as E;
    };
    return jsonEntries<E>(path, { ...rest, entry, document: spec });
};

// A list of entries keyed by `id`, edited one entry at a time (roles, shared accesses, capabilities).
export const openIdList = <D extends AnyDocument<"entries", false>>(
    spec: D,
    path: string,
    onInvalid?: (id: string, reason: string) => void,
    // What a file never written holds.
    starting?: readonly (DocumentUnit<D> & { readonly id: string })[],
): EditableIdListStore<DocumentUnit<D> & { readonly id: string }> => {
    if (spec.directory || spec.granularity !== "entries") {
        throw layoutError(spec, "a list of entries");
    }
    // SAFETY: an id list's schema reads entries that carry an id, which its store keys by.
    const schema = spec.schema as z.ZodType<DocumentUnit<D> & { readonly id: string }>;
    return idListFile(path, schema, onInvalid, spec, starting);
};

// A document stored as a directory of one file per entry.
export const openDirectory = <D extends AnyDocument<Granularity, true>>(spec: D, dir: string, entryId?: RegExp): JsonDir<DocumentUnit<D>> => {
    if (!spec.directory) {
        throw layoutError(spec, "a directory");
    }
    // SAFETY: each file is one unit, parsed by the document's own schema.
    const parse: Parameters<typeof jsonDir<DocumentUnit<D>>>[1] = (raw) => spec.schema.safeParse(raw).data as DocumentUnit<D> | undefined;
    return jsonDir<DocumentUnit<D>>(dir, parse, spec, entryId);
};

// When a ledger gives up its oldest lines. Every ledger names one, so whether it may lose history is said where it is
// opened: an audit trail may, a money log never may. What a cut keeps must sit well under `overBytes` at the ledger's
// real line size: a cut that leaves it over is made again by the very next append, a whole-file rewrite per line
// (2026-11-24, usage-readings.jsonl: 20,000 lines kept were 5.1 MB against a 4 MB cap).
export type LedgerCap =
    | "never"
    | {
          // Past this many bytes after an append, the ledger is rewritten to its newest whole lines, renamed over the old
          // file so a crash mid-rewrite leaves the whole ledger rather than a truncated one.
          readonly overBytes: number;
          // At most this many lines kept, the newest.
          readonly keepLines?: number;
          // At most this many bytes kept, in whole lines: only these are read, so a ledger far past its cap never
          // enters memory whole.
          readonly keepBytes?: number;
          // Handed the whole lines a cut is about to drop, oldest first, before the ledger is rewritten without them: a
          // crash between the two leaves them in both places, and a throw leaves the ledger uncut for the next append.
          readonly dropped?: (lines: Buffer) => Promise<void>;
      };

export interface LedgerOptions {
    readonly cap: LedgerCap;
    // Keep what was read and, on the next read, parse only the lines appended since (keptLines, below): for a ledger
    // never cut (`cap: "never"`) and read often, whose callers never change the entries they are handed.
    readonly keepParsed?: boolean;
}

export interface Appended {
    // Whether this append took the ledger past its cap and its oldest lines were dropped, for a store that holds the
    // ledger in memory and must drop them too.
    readonly pruned: boolean;
}

// An append-only ledger: written a line at a time, read whole.
export interface Ledger<E> {
    // Every entry this build can read, oldest first; [] for an absent ledger, and a throw for one that exists and cannot
    // be read, never an empty answer.
    readonly read: () => Promise<E[]>;
    // One line at the end. Appends to one path queue behind each other whichever handle makes them, so a store needs no
    // queue of its own; a failed one surfaces to its caller and the next still runs.
    readonly append: (entry: E) => Promise<Appended>;
    // Every entry this build can read, in turn: kept as it is, replaced, or deleted where `change` answers undefined. A
    // line this build cannot read stays. Queued with the appends; answers how many entries changed, writing nothing when
    // none did.
    readonly rewrite: (change: (entry: E) => E | undefined) => Promise<number>;
}

// One line of a ledger as today's entry: through the document's conversions, then its schema. Undefined for a torn line
// (a crash mid-append), one whose conversion fails, or one this build cannot read: it costs itself, never the ledger.
const ledgerEntry = <D extends AnyDocument<"entries", false>>(spec: D, line: string): DocumentUnit<D> | undefined => {
    try {
        // SAFETY: an "entries" conversion maps each element of the array it is given, so it answers an array.
        const [converted] = convertDocument(spec.history, "entries", [JSON.parse(line)]).value as unknown[];
        const parsed = spec.schema.safeParse(converted);
        // SAFETY: parsed by the document's own schema, whose output is DocumentUnit<D>.
        return parsed.success ? (parsed.data as DocumentUnit<D>) : undefined;
    } catch {
        // an unreadable line is one lost entry by design, the rest of the ledger still reads
        return undefined;
    }
};

// A ledger whose last line a crash cut short has no newline after it, and the next line appended would be glued onto the
// fragment and lost with it. So the first append a process makes to a ledger ends that line first; checked once per
// path until an append fails, since every line appended whole ends itself. Read and written only inside the path's queue, so two first
// appends cannot both add a newline.
const tailsMended = new Set<string>();

const mendTail = async (path: string): Promise<void> => {
    const handle = await open(path, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return;
    }
    try {
        const { size } = await handle.stat();
        if (size === 0) {
            return;
        }
        const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1);
        if (buffer[0] !== 0x0a) {
            await appendFile(path, "\n");
        }
    } finally {
        await handle.close();
    }
};

// The newest whole lines of an open file `size` bytes long, at most `keepBytes` of them when given, and where in the file
// they begin. One byte before the cut rides along, to tell a cut that fell on a line boundary from one inside a line,
// whose remains are dropped.
const newestLines = async (handle: FileHandle, size: number, keepBytes: number | undefined): Promise<{ readonly start: number; readonly lines: string[] }> => {
    const length = Math.min(keepBytes ?? size, size);
    const lead = length < size ? 1 : 0;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length + lead), 0, length + lead, size - length - lead);
    const chunk = buffer.subarray(0, bytesRead);
    const newline = lead === 0 ? -1 : chunk.indexOf(0x0a);
    const aligned = lead === 0 ? chunk : chunk.subarray(newline === -1 ? chunk.length : newline + 1);
    return {
        start: size - aligned.length,
        lines: aligned
            .toString("utf8")
            .split("\n")
            .filter((line) => line !== ""),
    };
};

// Cuts the ledger to its cap's newest lines once it has passed the cap; answers whether it did.
const pruneOver = async (path: string, cap: Exclude<LedgerCap, "never">): Promise<boolean> => {
    const handle = await open(path, "r");
    let kept: string[];
    try {
        const { size } = await handle.stat();
        if (size <= cap.overBytes) {
            return false;
        }
        const { start, lines } = await newestLines(handle, size, cap.keepBytes);
        const over = cap.keepLines === undefined ? 0 : Math.max(0, lines.length - cap.keepLines);
        kept = lines.slice(over);
        if (cap.dropped !== undefined) {
            const { buffer, bytesRead } = await handle.read(Buffer.alloc(start), 0, start, 0);
            await cap.dropped(Buffer.concat([buffer.subarray(0, bytesRead), ...lines.slice(0, over).map((line) => Buffer.from(`${line}\n`))]));
        }
    } finally {
        await handle.close();
    }
    await writeFileAtomic(path, kept.length === 0 ? "" : `${kept.join("\n")}\n`);
    return true;
};

// The writing half of a ledger, for a file of lines no document describes and nothing reads back as state: a debug
// series the diagnostics tools tail (resource-metrics.jsonl). Each line is one record with no newline in it.
export interface LineLog {
    readonly append: (line: string) => Promise<Appended>;
}

export const lineLog = (path: string, { cap }: LedgerOptions): LineLog => ({
    append: (line) =>
        queueOnFile(path, async () => {
            await mkdir(dirname(path), { recursive: true });
            const key = resolve(path);
            // Marked only while the last append held: one cut short (a full disk) may have left a torn line of its own.
            if (!tailsMended.delete(key)) {
                await mendTail(path);
            }
            await appendFile(path, `${line}\n`);
            tailsMended.add(key);
            return { pruned: cap !== "never" && (await pruneOver(path, cap)) };
        }),
});

// A document stored as JSON Lines, one entry per line, appended and rewritten whole only to cut it to its cap, or by a
// store that must delete from it (usage.jsonl, activity.jsonl): its document is `boot: false`, since the boot step reads whole JSON files,
// and every read converts each line instead. Lines this build cannot read stay in the file for the build that wrote
// them, until a cap cuts them with the rest of the oldest lines.
export const openLedger = <D extends AnyDocument<"entries", false>>(spec: D, path: string, options: LedgerOptions): Ledger<DocumentUnit<D>> => {
    if (spec.directory || spec.granularity !== "entries") {
        throw layoutError(spec, "a ledger of lines");
    }
    const lines = lineLog(path, options);
    const parse = (text: string): DocumentUnit<D>[] => text.split("\n").flatMap((line) => (line === "" ? [] : (ledgerEntry(spec, line) ?? [])));
    // One line after a change: itself where the change left its entry alone or this build cannot read it, undefined once gone.
    const lineAfter = (line: string, change: (entry: DocumentUnit<D>) => DocumentUnit<D> | undefined): string | undefined => {
        const entry = ledgerEntry(spec, line);
        const next = entry === undefined ? undefined : change(entry);
        if (entry === undefined || next === entry) {
            return line;
        }
        return next === undefined ? undefined : JSON.stringify(next);
    };
    return {
        read:
            options.keepParsed === true
                ? keptLines(path, parse)
                : async () => {
                      const text = await readFile(path, "utf8").catch(undefinedIfMissing);
                      return text === undefined ? [] : parse(text);
                  },
        append: (entry) => lines.append(JSON.stringify(entry)),
        rewrite: (change) =>
            queueOnFile(path, async () => {
                const text = (await readFile(path, "utf8").catch(undefinedIfMissing)) ?? "";
                const before = text.split("\n").filter((line) => line !== "");
                const after = before.map((line) => lineAfter(line, change));
                const changed = after.filter((line, index) => line !== before[index]).length;
                const kept = after.filter((line) => line !== undefined);
                if (changed > 0) {
                    await writeFileAtomic(path, kept.length === 0 ? "" : `${kept.join("\n")}\n`);
                }
                return changed;
            }),
    };
};

// What was read of a file: the bytes up to the end of its last whole line, their digest, and the entries they parsed to.
interface KeptRead<E> {
    readonly offset: number;
    readonly digest: Buffer;
    readonly entries: readonly E[];
}

/* READ WHAT WAS APPENDED (2026-11-24). usage.jsonl is never cut, and every read converted and checked all of it, 12
   thousand lines and 9 MB here, 280 ms of the event loop, at every turn start that asks whether a provider has been
   failing, every cold turn start, and every diagnostics question, to keep the few rows of the last hours. A ledger is
   appended to and nothing else, so the whole lines read last time read the same, and only what follows them is new:
   those alone are parsed. The file is still read whole and the part read before is checked against its digest (6 ms
   for those 9 MB), so the answer is exactly a whole read's whatever happened to the file: a last line still being
   written is parsed afresh each time and never kept, and a file cut, replaced or changed anywhere is parsed whole. */
const keptLines = <E>(path: string, parse: (text: string) => E[]): (() => Promise<E[]>) => {
    let kept: KeptRead<E> | undefined;
    return async () => {
        const bytes = await readFile(path).catch(undefinedIfMissing);
        if (bytes === undefined) {
            kept = undefined;
            return [];
        }
        let hash = createHash("sha256");
        let from: KeptRead<E> | undefined;
        if (kept !== undefined && kept.offset <= bytes.length) {
            hash.update(bytes.subarray(0, kept.offset));
            from = hash.copy().digest().equals(kept.digest) ? kept : undefined;
            hash = from === undefined ? createHash("sha256") : hash;
        }
        const fresh = bytes.subarray(from?.offset ?? 0);
        // Whole lines end at the last newline; a newline byte is never part of a longer UTF-8 character, so the text
        // decodes alike whether read in pieces cut there or at once.
        const whole = fresh.lastIndexOf(0x0a) + 1;
        const entries = [...(from?.entries ?? []), ...parse(fresh.subarray(0, whole).toString("utf8"))];
        kept = { offset: (from?.offset ?? 0) + whole, digest: hash.update(fresh.subarray(0, whole)).digest(), entries };
        return [...entries, ...parse(fresh.subarray(whole).toString("utf8"))];
    };
};

// A file no document describes: a cache the daemon regrows (a provider's model catalog), read through a parse of its
// own and never converted. What a later build cannot read it simply refills.
export const cacheFile = <T>(path: string, options: Pick<JsonFileOptions<T>, "parse" | "fallback" | "mode">): JsonFile<T> =>
    jsonFile<T>(path, options);

// The owner's yes to what an agent can write, one pin per key, kept under the history root where no workspace write
// reaches: a document of `{ approved: { [key]: pin } }`.
export interface ApprovalLedger<P> {
    // An unreadable ledger approves nothing: its pins read as none, and `unreadable` says why.
    readonly read: () => Promise<{ readonly approved: Readonly<Record<string, P>>; readonly unreadable: boolean }>;
    // A change that returns the pins it was handed writes nothing.
    readonly update: (change: (approved: Readonly<Record<string, P>>) => Readonly<Record<string, P>>) => Promise<void>;
}

type PinOf<D> = DocumentValue<D> extends { readonly approved: Readonly<Record<string, infer P>> } ? P : never;

export const openApprovalLedger = <D extends AnyDocument<"object", false>>(spec: D, path: string): ApprovalLedger<PinOf<D>> => {
    type Pins = { readonly approved: Readonly<Record<string, PinOf<D>>> };
    // SAFETY: PinOf<D> is read off DocumentValue<D>'s own `approved` record, so the value is Pins by construction.
    const file = openDocument<D, Pins>(spec, path, { fallback: () => ({ approved: {} }), read: (value) => value as Pins });
    return {
        read: async () => {
            const ledger = await file.state();
            return ledger.unreadable ? { approved: {}, unreadable: true } : { approved: ledger.value.approved, unreadable: false };
        },
        update: async (change) => {
            await file.update((ledger) => {
                const approved = change(ledger.approved);
                return approved === ledger.approved ? ledger : { approved };
            });
        },
    };
};
