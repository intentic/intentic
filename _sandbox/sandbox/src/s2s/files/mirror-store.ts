import { join } from "node:path";
import { S2sFileSha256Schema, S2sFilesGrantSchema, S2sMirrorStatusSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDirectory } from "../../store/open-document.js";

/* WHAT THIS SANDBOX REMEMBERS OF EACH MIRROR (2026-12-14), the mirroring side: one file per contact, on the history
 * volume, never in the mirror itself (where an agent could change it). It holds where the mirror is, the grant it was
 * last synced under, its status as the Messages tab shows it, and each file as this sandbox wrote it: its hash and the
 * stat it had right after, so a sync re-reads only what changed since (mirror-sync.ts).
 *
 * It is a cache's index: a file that does not parse is read as no file, and the next sync starts over from what is on
 * disk, keeping each file whose bytes still match the sharing sandbox's listing. */

const WrittenSchema = z.object({
    sha256: S2sFileSha256Schema,
    size: z.number().int().nonnegative(),
    // The stat right after this sandbox wrote it: still the same, the bytes are still the ones hashed.
    ino: z.number(),
    mtimeMs: z.number(),
});
export type WrittenFile = z.infer<typeof WrittenSchema>;

export const MirrorRecordSchema = z.object({
    contact: z.string(),
    // The grant (their side's `files`) the last sync ran under: a different one makes the mirror sync again.
    grant: S2sFilesGrantSchema.optional(),
    status: S2sMirrorStatusSchema,
    files: z.record(z.string(), WrittenSchema),
});
export type MirrorRecord = z.infer<typeof MirrorRecordSchema>;

export const s2sMirrorsDocument = defineDocument({
    root: "history",
    path: "s2s/mirrors/",
    // A cache's index: the target sandbox lists and fetches again.
    portability: "derived",
    directory: true,
    schema: MirrorRecordSchema,
});

export interface MirrorStore {
    readonly list: () => Promise<readonly MirrorRecord[]>;
    readonly put: (record: MirrorRecord) => Promise<void>;
    readonly remove: (contactId: string) => Promise<void>;
}

// Match the existing filenames: S2sRefSchema ids as encoded by encodeURIComponent (the colon becomes %3A).
const MIRROR_ENTRY_ID = /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]|%3A){0,99}$/u;

export const fileMirrorStore = (historyRoot: string): MirrorStore => {
    const records = openDirectory(s2sMirrorsDocument, join(historyRoot, s2sMirrorsDocument.path), MIRROR_ENTRY_ID);
    return {
        list: async () => (await records.list()).entries.map(({ id: _id, ...record }) => record),
        put: async (record) => records.write(encodeURIComponent(record.contact), record),
        remove: async (contactId) => {
            await records.remove(encodeURIComponent(contactId));
        },
    };
};
