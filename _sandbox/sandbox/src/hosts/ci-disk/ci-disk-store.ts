import { join } from "node:path";
import { CiDiskTroubleKindSchema, CiDiskTroubleSchema } from "@intentic/sandbox-contract/schemas/ci-disk";
import { z } from "zod";
import { opt } from "../../opt.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import type { CiDiskRecord, CiDiskStore } from "./ci-disk-watch.js";

// What the CI disk watch (ci-disk-watch.ts) keeps across restarts, by the connection key of each computer's own side: what
// is wrong there since when, and what the owner was last told, so a restart neither tells it again nor forgets it.
const CiDiskRecordSchema = CiDiskTroubleSchema.extend({ told: z.object({ at: z.number(), kind: CiDiskTroubleKindSchema }).optional() });

export const ciDisksDocument = defineDocument({
    root: "history",
    path: "ci-disks.json",
    // About this sandbox's own links, which do not travel, and read again from the next heartbeat.
    portability: "derived",
    schema: z.object({ computers: z.record(z.string(), CiDiskRecordSchema) }),
});

const keptRecord = ({ problem, told, ...record }: z.infer<typeof CiDiskRecordSchema>): CiDiskRecord => ({ ...record, ...opt("problem", problem), ...opt("told", told) });

export const fileCiDiskStore = (historyRoot: string): CiDiskStore => {
    const file = openDocument(ciDisksDocument, join(historyRoot, ciDisksDocument.path), { fallback: () => ({ computers: {} }) });
    return {
        read: async () => {
            const { computers } = await file.read();
            return Object.fromEntries(Object.entries(computers).map(([id, record]): [string, CiDiskRecord] => [id, keptRecord(record)]));
        },
        write: async (records) => {
            await file.update(() => ({ computers: { ...records } }));
        },
    };
};
