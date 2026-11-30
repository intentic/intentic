import { S2S_SEEN_IDS_MS } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import type { S2sDb } from "./store/s2s-db.js";

// THE ENVELOPE IDS ALREADY TAKEN (docs/architecture/messages.md, "Receiving", step 2): a retry of an envelope this sandbox
// already stored answers 200 and changes nothing. Each id is remembered 30 days, far past the day an envelope's `sentAt`
// may be behind (admission refuses an older one as a replay), so no id is forgotten while it could still be taken. A row
// each in s2s.db (store/s2s-db.ts), keyed by the id, so taking one costs one insert and asking costs one lookup.

// The ledger builds before s2s.db kept, one line per id: read only by the step that moves it into the database
// (store/s2s-import.ts).
export const s2sSeenIdsDocument = defineDocument({
    root: "history",
    path: "s2s/seen-ids.jsonl",
    // Left out of a bundle: s2s.db's snapshot carries the ids taken.
    portability: "derived",
    granularity: "entries",
    schema: z.object({ id: z.string(), at: z.number().int() }),
});

const SeenAtSchema = z.object({ at: z.number() });

// How many ids are taken between two sweeps of the ids past their 30 days.
const SWEEP_EVERY = 1_000;

export interface SeenIds {
    readonly has: (id: string) => Promise<boolean>;
    readonly add: (id: string) => Promise<void>;
}

export const sqliteSeenIds = ({ db }: Pick<S2sDb, "db">, now: () => number = Date.now): SeenIds => {
    let added = 0;
    return {
        has: async (id) => {
            const at = SeenAtSchema.safeParse(db.prepare("SELECT at FROM seen WHERE id = ?").get(id)).data?.at;
            return at !== undefined && now() - at <= S2S_SEEN_IDS_MS;
        },
        add: async (id) => {
            const at = now();
            db.prepare("INSERT INTO seen (id, at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at").run(id, at);
            added += 1;
            if (added % SWEEP_EVERY === 0) {
                db.prepare("DELETE FROM seen WHERE at < ?").run(at - S2S_SEEN_IDS_MS);
            }
        },
    };
};
