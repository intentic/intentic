import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { FilingRuleSchema } from "@intentic/sandbox-contract/schemas/filing";
import { z } from "zod";
import { statePath, stateRelPath } from "../state-paths.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

// How this workspace's downloads are filed: whether they are, what each folder is for in the owner's words, and what was
// learned from the files somebody moved. Settings of the workspace, so they are versioned and travel with it.

const StoredRuleSchema = FilingRuleSchema.extend({
    // When the file it was learned from arrived: moved on once more, that file corrects the rule rather than contradicting it.
    of: z.number(),
});
export type StoredRule = z.infer<typeof StoredRuleSchema>;

const StoredFilingSchema = z.object({
    on: z.boolean().default(false),
    reformat: z.boolean().optional(),
    dismissed: z.boolean().optional(),
    folders: z.record(z.string(), z.object({ line: z.string().optional(), auto: z.boolean().optional() })).default({}),
    rules: z.array(StoredRuleSchema).default([]),
    // Sites whose files went to more than one folder, as `<host> <ext>`: no rule is made of one again.
    mixed: z.array(z.string()).default([]),
});
export type StoredFiling = z.infer<typeof StoredFilingSchema>;

export const filingDocument = defineDocument({ path: stateRelPath(".intentic/config/filing.json"), schema: StoredFilingSchema });

export const freshFiling = (): StoredFiling => StoredFilingSchema.parse({});

export interface FilingStore {
    readonly read: () => Promise<StoredFiling>;
    readonly update: (change: (held: StoredFiling) => StoredFiling) => Promise<StoredFiling>;
}

export const fileFilingStore = (root: string): FilingStore => {
    const path = statePath(root, ".intentic/config/filing.json");
    const document = openDocument(filingDocument, path, { fallback: freshFiling });
    return {
        read: () => document.read(),
        update: async (change) => {
            await mkdir(dirname(path), { recursive: true });
            return document.update(change);
        },
    };
};
