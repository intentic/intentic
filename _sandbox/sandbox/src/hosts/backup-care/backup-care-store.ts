import { join } from "node:path";
import { BackupTroubleKindSchema, BackupTroubleSchema } from "@intentic/sandbox-contract/schemas/backup-trouble";
import { z } from "zod";
import { present } from "../../opt.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { BackupCareStore } from "./backup-care.js";

// What the watch over this sandbox's backups (backup-care.ts) keeps across restarts: what is wrong, on which computer, and
// what the owner was last told, so a restart neither tells it again nor forgets how long a place has stood empty.
const BackupCareRecordSchema = z.object({
    id: z.string(),
    trouble: BackupTroubleSchema.optional(),
    told: z.object({ at: z.number(), kind: BackupTroubleKindSchema }).optional(),
    bareSince: z.number().optional(),
});

export const backupCareDocument = defineDocument({
    root: "history",
    path: "backup-care.json",
    // About the computer this sandbox runs on, and read again from its next listing.
    portability: "derived",
    schema: z.object({ record: BackupCareRecordSchema.optional() }),
});

export const fileBackupCareStore = (historyRoot: string): BackupCareStore => {
    const file = openDocument(backupCareDocument, join(historyRoot, backupCareDocument.path), { fallback: () => ({}) });
    return {
        read: async () => {
            const { record } = await file.read();
            return record === undefined ? undefined : { ...present({ trouble: record.trouble, told: record.told, bareSince: record.bareSince }), id: record.id };
        },
        write: async (record) => {
            await file.update(() => ({ record: { ...record } }));
        },
    };
};
