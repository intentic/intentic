import type { z } from "zod";
import type { DocumentSpec } from "../evolution/documents.js";
import { jsonFile } from "../json-file.js";
import { carryUnknown } from "../evolution/passthrough.js";
import { holdsAt, revisionOf } from "../record-revision.js";

// JSON file store for entries keyed by id: an invalid entry is skipped and reported rather than thrown, and writes
// preserve unknown fields so an entry from a newer build survives a rollback.
export interface IdListStore<T> {
    // All entries that validated, in file order.
    readonly list: () => Promise<T[]>;
    readonly get: (id: string) => Promise<T | undefined>;
    // Matches by id; upserting an existing id replaces its entry where it stands.
    readonly upsert: (value: T) => Promise<void>;
    // True if an entry with that id existed and was removed.
    readonly remove: (id: string) => Promise<boolean>;
}

// The same store for entries a screen writes whole (roles, shared accesses), whose writes are checked against the revision they
// were made from (record-revision.ts).
export interface RevisedIdListStore<T> extends IdListStore<T> {
    // `upsert`, made only while the entry stored under the value's id is still at revision `base` (StaleRevision when it
    // moved or went, checked in the same update as the write); any entry when `base` is undefined. Answers the revision
    // the entry is stored at after.
    readonly upsertAt: (value: T, base: string | undefined) => Promise<string>;
}

export interface EditableIdListStore<T> extends RevisedIdListStore<T> {
    // Changes any number of entries in one write: what `change` answers for each this build can read, itself to leave it.
    readonly change: (change: (value: T) => T) => Promise<void>;
}

// Extracts an entry's id without validating its shape, to key the raw read-modify-write and to name it in warnings.
const rawId = (entry: unknown): string | undefined => {
    const id = (entry as { id?: unknown } | null)?.id;
    return typeof id === "string" ? id : undefined;
};

// `onInvalid` hears an unreadable entry when it appears, not on every read: an unchanged file is read many times a
// minute, and the manifest-problems registry (`report`) is what keeps the standing record.
export const idListFile = <T extends { readonly id: string }>(
    path: string,
    schema: z.ZodType<T>,
    onInvalid?: (id: string, reason: string) => void,
    document?: DocumentSpec,
    // What a file never written holds; its first write writes them too, so one removed from it stays removed.
    starting: readonly T[] = [],
): EditableIdListStore<T> => {
    // `${id}\0${reason}` of every entry the previous read could not parse.
    let reported = new Set<string>();
    const file = jsonFile<unknown[]>(path, {
        // Only checks that the value is an array; anything else is treated as empty.
        parse: (raw, report) => {
            if (!Array.isArray(raw)) {
                return undefined;
            }
            const unreadable = new Set<string>();
            for (const entry of raw) {
                const parsed = schema.safeParse(entry);
                if (parsed.success) {
                    continue;
                }
                const id = rawId(entry) ?? "<unnamed>";
                const reason = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
                const signature = `${id}\u0000${reason}`;
                unreadable.add(signature);
                if (!reported.has(signature)) {
                    onInvalid?.(id, reason);
                }
                report({ kind: "invalidEntry", detail: `${id}, ${reason}` });
            }
            reported = unreadable;
            return raw;
        },
        fallback: () => [...starting],
        ...(document === undefined ? {} : { document }),
    });
    const read = async (): Promise<T[]> =>
        (await file.read()).flatMap((entry) => {
            const parsed = schema.safeParse(entry);
            return parsed.success ? [parsed.data] : [];
        });
    // The replaced entry's keys this build does not know ride along, so an edit after a rollback keeps them. An entry
    // this build cannot read stands at no revision, so a checked write over it is refused rather than guessed.
    const upsertAt = async (value: T, base: string | undefined): Promise<string> => {
        let revision = "";
        await file.update((entries) => {
            const before = entries.find((entry) => rawId(entry) === value.id);
            const parsed = before === undefined ? undefined : schema.safeParse(before).data;
            holdsAt(parsed, base);
            const written = before === undefined || parsed === undefined ? value : carryUnknown(before, parsed, value);
            revision = revisionOf(schema.safeParse(written).data ?? value);
            return before === undefined
                ? [...entries, written]
                : entries.flatMap((entry) => (entry === before ? [written] : rawId(entry) === value.id ? [] : [entry]));
        });
        return revision;
    };
    return {
        list: read,
        get: async (id) => (await read()).find((entry) => entry.id === id),
        upsert: async (value) => {
            await upsertAt(value, undefined);
        },
        upsertAt,
        change: async (change) => {
            await file.update((entries) => {
                const next = entries.map((entry) => {
                    const parsed = schema.safeParse(entry).data;
                    const changed = parsed === undefined ? undefined : change(parsed);
                    return parsed === undefined || changed === undefined || changed === parsed ? entry : carryUnknown(entry, parsed, changed);
                });
                return next.every((entry, at) => entry === entries[at]) ? entries : next;
            });
        },
        remove: async (id) => {
            let removed = false;
            await file.update((entries) => {
                const next = entries.filter((entry) => rawId(entry) !== id);
                removed = next.length !== entries.length;
                // Returned unchanged by reference when nothing matched, so removing an absent id writes nothing.
                return removed ? next : entries;
            });
            return removed;
        },
    };
};
