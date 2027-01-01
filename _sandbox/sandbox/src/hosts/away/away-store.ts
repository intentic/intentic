import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { HostLeftSchema } from "@intentic/sandbox-contract/schemas/hosts";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";
import { opt } from "../../opt.js";
import type { AwayRecord, AwayStore } from "./computer-away.js";

// What the away watch (computer-away.ts) keeps across restarts, by the connection key of each computer's native side:
// whether it held a socket at the last write, else since when it has been away, what it said as it went, and whether the
// owner was told.
const AwayRecordSchema = z.object({
    since: z.number(),
    connected: z.literal(true).optional(),
    left: HostLeftSchema.optional(),
    told: z.number().optional(),
});

export const computersAwayDocument = defineDocument({
    root: "history",
    path: "computers-away.json",
    // Which of the owner's computers are away and whether they were told: about this sandbox's own links, which do not
    // travel (host-enrollments.json is identity), and regrown from the next connect or drop.
    portability: "derived",
    schema: z.object({ computers: z.record(z.string(), AwayRecordSchema) }),
});

// Absent or unreadable reads as nothing remembered: every computer starts over from what the hub hears.
export const fileAwayStore = (historyRoot: string): AwayStore => {
    const file = openDocument(computersAwayDocument, join(historyRoot, computersAwayDocument.path), { fallback: () => ({ computers: {} }) });
    return {
        read: async () => {
            const { computers } = await file.read();
            return Object.fromEntries(Object.entries(computers).map(([id, record]): [string, AwayRecord] => [id, keptRecord(record)]));
        },
        write: async (records) => {
            await file.update((current) => (isDeepStrictEqual(current.computers, records) ? current : { computers: { ...records } }));
        },
    };
};

// The record as the watch holds it, its absent fields left out rather than spelled undefined.
const keptRecord = (record: z.infer<typeof AwayRecordSchema>): AwayRecord => ({
    since: record.since,
    ...opt("connected", record.connected),
    ...opt("left", record.left),
    ...opt("told", record.told),
});
