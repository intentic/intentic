import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDocument } from "../../../store/open-document.js";

// WHICH BACKUP PROBLEMS WERE ALREADY HANDED TO AN AGENT (backup-handover.ts), kept across daemon restarts. The backup
// engine keeps its problems in memory and meets them again after a restart as new; this is what tells the hand-over it
// spent its one try on that problem before, so a restart never starts a second fix conversation for it. A repository's
// records go when its problem is over (a push went), so the same trouble met again another day is a new problem.

const HandoverSchema = z.object({
    repo: z.string(),
    kind: z.string(),
    // The problem's words, reduced so the same trouble reads the same each time it is met (handoverSignature).
    signature: z.string(),
    conversation: z.string(),
    at: z.number(),
});
export type HandoverRecord = z.infer<typeof HandoverSchema>;

const HandoversFileSchema = z.object({ handovers: z.array(HandoverSchema) });
type HandoversFile = z.infer<typeof HandoversFileSchema>;

export const backupHandoversDocument = defineDocument({
    root: "history",
    path: "backup-handovers.json",
    // Which backup problems this sandbox already gave an agent: ordinary state, harmless where it arrives.
    portability: "carry",
    schema: HandoversFileSchema,
});

// A repository whose problem never clears keeps at most this many: each a distinct problem met in one stretch.
const PER_REPO = 20;

export type HandoverKey = Pick<HandoverRecord, "repo" | "kind" | "signature">;

export interface HandoverLedger {
    readonly find: (key: HandoverKey) => Promise<HandoverRecord | undefined>;
    readonly add: (record: HandoverRecord) => Promise<void>;
    readonly remove: (key: HandoverKey) => Promise<void>;
    // Every record of a repository: its problem is over.
    readonly forget: (repo: string) => Promise<void>;
}

/**
 * The words of a problem as the same trouble says them each time: what varies between two meetings of it (a commit, a
 * count, a time, spacing) left out. Hashed, so no output of git's sits in the file.
 */
export const handoverSignature = (reason: string): string =>
    createHash("sha256")
        .update(
            reason
                .toLowerCase()
                .replaceAll(/\b[0-9a-f]{7,64}\b/gu, "#")
                .replaceAll(/\d+/gu, "0")
                .replaceAll(/\s+/gu, " ")
                .trim(),
        )
        .digest("hex")
        .slice(0, 16);

const sameKey = (record: HandoverRecord, key: HandoverKey): boolean => record.repo === key.repo && record.kind === key.kind && record.signature === key.signature;

// What a list of records becomes with one more: the same key's earlier record replaced, the repository's oldest dropped past PER_REPO.
const withRecord = (records: readonly HandoverRecord[], record: HandoverRecord): HandoverRecord[] => {
    const kept = records.filter((each) => !sameKey(each, record));
    const ofRepo = kept.filter((each) => each.repo === record.repo);
    const dropped = new Set(ofRepo.slice(0, Math.max(0, ofRepo.length + 1 - PER_REPO)));
    return [...kept.filter((each) => !dropped.has(each)), record];
};

/** The ledger in `<history>/backup-handovers.json`. */
export const fileHandoverLedger = (historyRoot: string): HandoverLedger => {
    const file = openDocument(backupHandoversDocument, join(historyRoot, backupHandoversDocument.path), {
        fallback: (): HandoversFile => ({ handovers: [] }),
    });
    return {
        find: async (key) => (await file.read()).handovers.find((record) => sameKey(record, key)),
        add: async (record) => {
            await file.update((current) => ({ handovers: withRecord(current.handovers, record) }));
        },
        remove: async (key) => {
            await file.update((current) => ({ handovers: current.handovers.filter((record) => !sameKey(record, key)) }));
        },
        forget: async (repo) => {
            if ((await file.read()).handovers.some((record) => record.repo === repo)) {
                await file.update((current) => ({ handovers: current.handovers.filter((record) => record.repo !== repo) }));
            }
        },
    };
};

/** The same ledger held in memory, for a caller with nowhere to keep it (tests). */
export const memoryHandoverLedger = (): HandoverLedger & { readonly records: () => readonly HandoverRecord[] } => {
    let records: HandoverRecord[] = [];
    return {
        records: () => records,
        find: async (key) => records.find((record) => sameKey(record, key)),
        add: async (record) => {
            records = withRecord(records, record);
        },
        remove: async (key) => {
            records = records.filter((record) => !sameKey(record, key));
        },
        forget: async (repo) => {
            records = records.filter((record) => record.repo !== repo);
        },
    };
};
