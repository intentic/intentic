import { DatabaseSync } from "node:sqlite";
import { siblingModule, workerPool } from "@intentic/base/worker-calls";
import { isConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentsRegistry } from "../../../conversations/registry/agents-registry.js";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";

// THE CONVERSATIONS' ROWS AS THEY TRAVEL: a snapshot of the database with only what another sandbox may have, and that
// snapshot made ready to be taken in there. Both ends work on a file of their own, never on the live database.

export interface ConversationRow {
    readonly id: string;
    readonly createdAt: number;
    readonly updatedAt: number;
    // Somebody's assistant, of which each person has one on every sandbox under the same id.
    readonly home: boolean;
    // Private to those it names: it is theirs to show, never this copy's.
    readonly sealed: boolean;
}

type Known = Pick<PersistedAgent, "id" | "createdAt" | "updatedAt" | "seal"> & { readonly identity: Pick<PersistedAgent["identity"], "home"> };

// Another sandbox's conversation, shown here as a child of one of ours.
const isElsewhere = (id: string): boolean => id.startsWith("linked-");

const rowOf = ({ id, createdAt, updatedAt, seal, identity }: Known): ConversationRow => ({
    id,
    createdAt,
    updatedAt,
    home: identity.home === true,
    sealed: seal !== undefined,
});

/** Every conversation here, filed away ones too. */
export const conversationRows = (agents: Pick<AgentsRegistry, "ids" | "entry">): ConversationRow[] =>
    agents.ids().flatMap((id) => {
        const entry = isElsewhere(id) ? undefined : agents.entry(id);
        return entry === undefined ? [] : [rowOf(entry)];
    });

/** Those in a snapshot. */
export const arrivedRows = (path: string): ConversationRow[] => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        // SAFETY: the columns the query names; `record` is JSON by the table's own check, written by a registry of ours.
        const rows = db.prepare("SELECT id, record FROM conversation ORDER BY id").all() as { id: string; record: string }[];
        return rows
            .filter(({ id }) => isConversationId(id) && !isElsewhere(id))
            .map(({ id, record }) => rowOf({ ...(JSON.parse(record) as Known), id }));
    } finally {
        db.close();
    }
};

// What belongs to a conversation where it runs: turns in flight, watches that wait, what it can be put back to.
const LOCAL_TABLES = ["turn_journal", "watch", "checkpoint", "fire_journal", "fire_journal_by_conversation", "fire_admission"];

// What waits to happen would happen twice, and a session is a file of its model's runtime that stays: without the name of
// one, the next turn opens another from the transcript.
const LOCAL_KEYS = ["queue", "limitHold", "landMarks", "pick", "sessionId", "context", "freshPending"];

const withoutLocal = (record: string): string => {
    const kept = JSON.parse(record) as Record<string, unknown> & { social?: Record<string, unknown>; placement?: Record<string, unknown> };
    for (const key of LOCAL_KEYS) {
        delete kept[key];
    }
    for (const key of ["unsentAt", "landRequested"]) {
        delete kept.social?.[key];
    }
    // The machine its checkout is on.
    delete kept.placement?.["runner"];
    return JSON.stringify(kept);
};

// Not waited onto the disk: until it is done with, the file is nobody's, and made again if the power goes.
const inFile = (path: string, work: (db: DatabaseSync) => void): void => {
    // Children and parents are renamed one after the other, so the references hold again only at the end.
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    try {
        db.exec("PRAGMA synchronous = OFF");
        // What is deleted is written over, so it is not in the file that goes.
        db.exec("PRAGMA secure_delete = ON");
        db.exec("BEGIN");
        work(db);
        db.exec("COMMIT");
    } finally {
        db.close();
    }
};

const keepOnly = (db: DatabaseSync, ids: ReadonlySet<string>): void => {
    const [conversation, repos] = [
        db.prepare("DELETE FROM conversation WHERE id = ?"),
        db.prepare("DELETE FROM conversation_repo WHERE conversation_id = ?"),
    ];
    // SAFETY: the one column the query names.
    for (const { id } of db.prepare("SELECT id FROM conversation").all() as { id: string }[]) {
        if (!ids.has(id)) {
            repos.run(id);
            conversation.run(id);
        }
    }
};

/** A snapshot of the live database at `from`, with the rows of `ids` alone, and in those nothing that is this sandbox's own. */
export const snapshotToTravel = (from: string, to: string, ids: ReadonlySet<string>): void => {
    // A connection of its own, which a WAL database gives a consistent reading while the daemon writes on.
    const live = new DatabaseSync(from, { readOnly: true });
    try {
        live.prepare("VACUUM INTO ?").run(to);
    } finally {
        live.close();
    }
    inFile(to, (db) => {
        for (const table of LOCAL_TABLES) {
            db.exec(`DELETE FROM ${table}`);
        }
        keepOnly(db, ids);
        const update = db.prepare("UPDATE conversation SET record = ? WHERE id = ?");
        // SAFETY: the columns the query names.
        for (const { id, record } of db.prepare("SELECT id, record FROM conversation").all() as { id: string; record: string }[]) {
            update.run(withoutLocal(record), id);
        }
    });
};

export interface Landing {
    readonly id: string;
    // The id it has here: its own, or another where a home of that id is here already.
    readonly as: string;
}

/** Leaves in what arrived the rows that land, under the ids they have here. Run again, it changes nothing more. */
export const readyToLand = (path: string, landing: readonly Landing[], homeTitle: string): void =>
    inFile(path, (db) => {
        for (const table of LOCAL_TABLES) {
            db.exec(`DELETE FROM ${table}`);
        }
        keepOnly(db, new Set(landing.flatMap(({ id, as }) => [id, as])));
        for (const { id, as } of landing.filter((one) => one.id !== one.as)) {
            // Its children and its branch name it too.
            db.prepare("UPDATE conversation SET record = replace(record, ?, ?)").run(id, as);
            db.prepare("UPDATE conversation SET id = ? WHERE id = ?").run(as, id);
            db.prepare("UPDATE conversation_repo SET conversation_id = ? WHERE conversation_id = ?").run(as, id);
            // SAFETY: the one column the query names.
            const row = db.prepare("SELECT record FROM conversation WHERE id = ?").get(as) as { record: string } | undefined;
            if (row !== undefined) {
                const record = JSON.parse(row.record) as { identity?: Record<string, unknown>; social?: Record<string, unknown> };
                delete record.identity?.["home"];
                record.social = { ...record.social, title: { text: homeTitle, source: "user" } };
                db.prepare("UPDATE conversation SET record = ? WHERE id = ?").run(JSON.stringify(record), as);
            }
        }
    });

export type RowsAsk =
    | { readonly do: "snapshot"; readonly from: string; readonly to: string; readonly ids: readonly string[] }
    | { readonly do: "read"; readonly path: string }
    | { readonly do: "land"; readonly path: string; readonly landing: readonly Landing[]; readonly homeTitle: string };

/** Those three on a thread of their own (conversation-rows-worker.ts), which ends when nothing asked for a while. */
export const rowsThread = (): {
    readonly snapshot: (from: string, to: string, ids: readonly string[]) => Promise<void>;
    readonly read: (path: string) => Promise<ConversationRow[]>;
    readonly land: (path: string, landing: readonly Landing[], homeTitle: string) => Promise<void>;
} => {
    const thread = workerPool<RowsAsk>(siblingModule(import.meta, "conversation-rows-worker"), undefined, 1);
    return {
        snapshot: async (from, to, ids) => await thread.call({ do: "snapshot", from, to, ids }),
        read: async (path) => await thread.call({ do: "read", path }),
        land: async (path, landing, homeTitle) => await thread.call({ do: "land", path, landing, homeTitle }),
    };
};
