import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { type Backlog, BacklogItemSchema, BacklogPaceSchema, BacklogSchema } from "@intentic/sandbox-contract/schemas/backlogs";
import { ConversationIdSchema } from "@intentic/sandbox-contract/schemas/agent";
import { z } from "zod";
import { stateRelPath } from "../state-paths.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDirectory, openEntries } from "../store/open-document.js";
import { keyedEntries } from "../store/plain-files/keyed-entries.js";

// Two documents: what each backlog is, as somebody wrote it (tracked, reviewable), and one file each for its items, its
// pace and where its batches stand, which every batch rewrites.
export const backlogsDocument = defineDocument({
    path: stateRelPath(".intentic/config/backlogs.json"),
    schema: BacklogSchema,
    granularity: "entries",
});

export const BacklogLedgerSchema = z.object({
    pace: BacklogPaceSchema,
    // When the pace was set, which a daily one counts its first day from.
    paceAt: z.number(),
    group: z.string().optional(),
    // The chat its batches run in, and how many it has had.
    chat: z.object({ conversationId: ConversationIdSchema, batches: z.number().int() }).optional(),
    // The batch in progress; on file as the sandbox starts, it is one a restart cut.
    batch: z.object({ conversationId: ConversationIdSchema, items: z.array(z.string()), startedAt: z.number(), resumed: z.number().int() }).optional(),
    lastAt: z.number().optional(),
    // The last daily moment already answered, by a batch or by there being nothing to take.
    dayAt: z.number().optional(),
    // Batches in a row that settled nothing.
    empty: z.number().int(),
    trouble: z.string().optional(),
    items: z.array(BacklogItemSchema),
});
export type BacklogLedger = z.infer<typeof BacklogLedgerSchema>;

export const backlogLedgersDocument = defineDocument({
    path: stateRelPath(".intentic/records/backlogs/"),
    directory: true,
    schema: BacklogLedgerSchema,
});

const freshLedger = (now: number): BacklogLedger => ({ pace: { kind: "off" }, paceAt: now, empty: 0, items: [] });

export interface BacklogsStore {
    readonly list: () => Promise<readonly Backlog[]>;
    readonly get: (id: string) => Promise<Backlog | undefined>;
    readonly save: (backlog: Backlog) => Promise<void>;
    readonly remove: (id: string) => Promise<boolean>;
    readonly ledger: (id: string) => Promise<BacklogLedger>;
    // One change at a time to each list; a change that answers the same ledger writes nothing.
    readonly update: (id: string, change: (ledger: BacklogLedger) => BacklogLedger) => Promise<BacklogLedger>;
}

export const fileBacklogsStore = (root: string, now: () => number = Date.now): BacklogsStore => {
    const definitions = openEntries(backlogsDocument, join(root, backlogsDocument.path));
    const keyed = keyedEntries(definitions, "id");
    const ledgers = openDirectory(backlogLedgersDocument, join(root, backlogLedgersDocument.path));
    const inOrder = keyedLock<string>();
    const ledger = async (id: string): Promise<BacklogLedger> => (await ledgers.read(id)) ?? freshLedger(now());
    return {
        list: () => definitions.read(),
        get: keyed.get,
        save: async (backlog) => {
            if ((await keyed.save(backlog, false)) === "missing") {
                await keyed.save(backlog, true);
            }
        },
        remove: (id) =>
            inOrder(id, async () => {
                const removed = await keyed.remove(id);
                await ledgers.remove(id);
                return removed;
            }),
        ledger: (id) => inOrder(id, () => ledger(id)),
        update: (id, change) =>
            inOrder(id, async () => {
                const before = await ledger(id);
                const after = change(before);
                if (after !== before) {
                    await ledgers.write(id, after);
                }
                return after;
            }),
    };
};
