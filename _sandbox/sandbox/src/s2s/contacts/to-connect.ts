import { join } from "node:path";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import { openDocument } from "../../store/open-document.js";

// Only the editor can pair over the person's sessions at both ends. Keep the id the fleet gave us
// until then, even when the editor was closed for the whole build.
export const toConnectDocument = defineDocument({
    root: "history",
    path: "s2s/to-connect.json",
    portability: "identity",
    note: "Pending pairings belong to the assistant that created the sandboxes.",
    schema: z.object({ waiting: z.array(z.object({ sandboxId: z.string(), person: z.string(), at: z.number().int() })) }),
});

const WEEK = 7 * 24 * 60 * 60 * 1000;

export const fileToConnect = (historyRoot: string, now: () => number, changed: () => void) => {
    const file = openDocument(toConnectDocument, join(historyRoot, toConnectDocument.path), { fallback: () => ({ waiting: [] }), onUnreadable: "refuse" });
    type Waiting = Awaited<ReturnType<typeof file.read>>["waiting"];
    const update = async (edit: (waiting: Waiting) => Waiting): Promise<Waiting> => {
        let wrote = false;
        const result = await file.update((held) => {
            const cutoff = now() - WEEK;
            const waiting = edit(held.waiting.filter((row) => row.at > cutoff));
            if (waiting.length === held.waiting.length && waiting.every((row, i) => row === held.waiting[i])) {
                return held;
            }
            wrote = true;
            return { waiting };
        });
        if (wrote) {
            changed();
        }
        return result.waiting;
    };
    const sweep = () => update((waiting) => waiting);
    return {
        remember: async (sandboxId: string, owner: string): Promise<void> => {
            const person = owner.toLowerCase();
            await update((waiting) => [{ sandboxId, person, at: now() }, ...waiting.filter((row) => row.sandboxId !== sandboxId || row.person !== person)]);
        },
        forget: async (sandboxId: string, person?: string): Promise<void> => {
            await update((waiting) => waiting.filter((row) => row.sandboxId !== sandboxId || (person !== undefined && row.person !== person.toLowerCase())));
        },
        list: async (person: string): Promise<string[]> => (await sweep()).filter((row) => row.person === person.toLowerCase()).map((row) => row.sandboxId),
        sweep,
    };
};

export type ToConnect = ReturnType<typeof fileToConnect>;
