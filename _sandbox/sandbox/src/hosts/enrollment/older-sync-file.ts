import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import { hostEnrollmentsDocument } from "../../peers/enrollment.js";
import { convertDocument } from "../../store/evolution/conversions.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { defineStep } from "../../store/evolution/state-steps.js";
import { type JsonFile, ManifestUnreadableError } from "../../store/json-file.js";
import { openEntries } from "../../store/open-document.js";
import { fileDigestOf, granted, type Install, keyMaterialOf, syncOf, withoutFiles } from "./install-records.js";

/* THE SYNC ENROLLMENTS AS RELEASES BEFORE 1.468.0 KEEP THEM: a file of their own, one entry per key. Its rows are folded
   into the installs' records at boot, and it goes on being written from them, so a sandbox put back on an older release
   finds every computer still enrolled and every revoked one still gone. This whole module goes with the older of the two
   floors its two halves name. */

const SyncEnrollmentSchema = z.object({
    // The authorized_keys line.
    key: z.string(),
    // sha256 of the sync token.
    tokenDigest: z.string(),
    mode: z.enum(["sync", "mirror"]),
    machine: z.string(),
    enrolledAt: z.number(),
    seenAt: z.number().optional(),
    machineId: z.string().optional(),
    environment: z.string().optional(),
});
type SyncEnrollment = z.infer<typeof SyncEnrollmentSchema>;

export const syncEnrollmentsDocument = defineDocument({
    root: "history",
    path: "sync-enrollments.json",
    portability: "identity",
    note: "Re-pair desktop sync from the Sync tab.",
    schema: SyncEnrollmentSchema,
    granularity: "entries",
});

// One JsonFile handle per historyRoot so file-memo caches sync-enrollments.json across writes and token checks.
const syncFiles = new Map<string, JsonFile<SyncEnrollment[]>>();
const syncFile = (historyRoot: string): JsonFile<SyncEnrollment[]> => {
    const held = syncFiles.get(historyRoot);
    if (held !== undefined) {
        return held;
    }
    const opened = openEntries(syncEnrollmentsDocument, join(historyRoot, syncEnrollmentsDocument.path), { mode: 0o600, idKeys: ["key"], onUnreadable: "refuse" });
    syncFiles.set(historyRoot, opened);
    return opened;
};

const rowOf = (held: Install): SyncEnrollment[] => {
    const { files, hash, enrolledAt } = held;
    return files === undefined ? [] : [{ key: files.key, tokenDigest: files.tokenDigest ?? hash, enrolledAt, ...syncOf(held, files) }];
};

// compat(daemon<1.468.0): an older release this sandbox is rolled back to reads its computers' keys from here.
// Written before the records themselves: the fold below believes this file, so a daemon that dies between the two writes
// comes back to what the second one was about to say.
export const keepSyncFile = async (historyRoot: string, installs: readonly Install[]): Promise<void> => {
    const rows = installs.flatMap(rowOf);
    await syncFile(historyRoot).update((held) => (isDeepStrictEqual(held, rows) ? held : rows));
};

// That file's being unreadable, when it is: the fold left its computers out of the records then, so no answer about one of
// them can be told from "nobody", which a computer would take for a revoke and its owner for a revoke that is done.
export const syncFileProblem = async (historyRoot: string): Promise<ManifestUnreadableError | undefined> => {
    const stored = await syncFile(historyRoot).state();
    return stored.unreadable ? new ManifestUnreadableError(syncEnrollmentsDocument.path, stored.detail) : undefined;
};

// The records with exactly the file grants these rows hold: one on the install each row says it is (install-records.ts `granted`),
// or on a record of its own, and none where an older release dropped the row. That file never says who paired a computer: a row
// that is still the grant its record holds, by its key and its token, keeps whoever the record names (paired-by.ts).
const withRowsOf = (records: readonly Install[], rows: readonly SyncEnrollment[]): Install[] => {
    const keys = new Set(rows.map((row) => keyMaterialOf(row.key)));
    return rows.reduce<Install[]>(
        (held, { tokenDigest, machine, enrolledAt, ...row }) => {
            const same = records.find((record) => fileDigestOf(record) === tokenDigest && record.files !== undefined && keyMaterialOf(record.files.key) === keyMaterialOf(row.key));
            return granted(held, { ...row, mintedBy: same?.files?.mintedBy, digest: tokenDigest, name: machine, at: enrolledAt });
        },
        records.flatMap((held) => (held.files === undefined || keys.has(keyMaterialOf(held.files.key)) ? [held] : withoutFiles(held))),
    );
};

// The device enrollments a step reads: brought to today's shape as the store would, unknown fields kept, and undefined when
// this build could not read them.
const hostsIn = (text: string | undefined): readonly Install[] | undefined => {
    const raw = text === undefined ? { hosts: [] } : parseJsonOr(text, undefined);
    const { value } = raw === undefined ? { value: raw } : convertDocument(hostEnrollmentsDocument.history, hostEnrollmentsDocument.granularity, raw);
    // SAFETY: the document's own schema has just accepted it, and its fields are an Install's.
    return hostEnrollmentsDocument.schema.safeParse(value).success ? (value as { readonly hosts: Install[] }).hosts : undefined;
};

export const foldSyncEnrollmentsStep = defineStep({
    id: "one-enrollment-per-install",
    describe: "folds each computer's desktop-sync enrollment into its device enrollment",
    // compat(state<1.468.0): what an older release enrolled, before this build or while the sandbox was back on it.
    plan: async ({ roots, read }) => {
        const older = await read(join(roots.history, syncEnrollmentsDocument.path));
        const rows: unknown = older === undefined ? undefined : parseJsonOr(older, undefined);
        const path = join(roots.history, hostEnrollmentsDocument.path);
        const hosts = hostsIn(await read(path));
        if (hosts === undefined || !Array.isArray(rows)) {
            return undefined;
        }
        const next = withRowsOf(
            hosts,
            rows.flatMap((row) => SyncEnrollmentSchema.safeParse(row).data ?? []),
        );
        return isDeepStrictEqual(next, hosts)
            ? undefined
            : {
                  changes: ["brings the computers' file access onto their device enrollments"],
                  writes: new Map([[path, `${JSON.stringify({ hosts: next }, undefined, 2)}\n`]]),
              };
    },
});
