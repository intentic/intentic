import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { openSqlite } from "@intentic/base/sqlite";
import { accessFolder } from "@intentic/sandbox-contract/policy/fence-paths";
import { z } from "zod";
import { membersDocument } from "../auth/auth.js";
import { accessProfilesDocument } from "../auth/principals/access-profiles-store.js";
import { conversationsDbPath } from "../store/conversations-db.js";
import { defineStep } from "../store/evolution/state-steps.js";

// NAMED AREAS BECOME THE FOLDERS THEY HELD (2026-12-27). An access used to name areas, ids of folder lists in a tracked
// file of their own (`areas.json`, `slices.json` before 2026-09-20), so changing one person's folders could move another's,
// and deleting an area emptied everyone still holding it. An access names its folders itself now. This step writes them
// in: on every row of the roster and every shared access, on the fence each conversation was born with and on each message
// waiting in its queue; then the file goes.
// An id the file does not have stays as it is, admitting nothing as it did, and the roster's check names whose it is
// (access/invariant.ts). A folder ends in a slash and no id ever held one, so a second run, or a file put back from a
// backup, finds nothing more to turn.

const AREAS = [STATE_DIR, "config", "areas.json"].join("/");
const FORMER_AREAS = [STATE_DIR, "config", "slices.json"].join("/");

const AreasFileSchema = z.array(z.unknown());
const AreaEntrySchema = z.object({ id: z.string(), folders: z.array(z.string()) });
type JsonObject = Readonly<Record<string, JsonValue>>;
const isObject = (value: JsonValue | undefined): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);
const isList = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);

type Folders = ReadonlyMap<string, readonly string[]>;

const areasIn = (text: string): Folders =>
    new Map(
        (AreasFileSchema.safeParse(parseJsonOr(text, undefined)).data ?? []).flatMap((entry) => {
            const area = AreaEntrySchema.safeParse(entry).data;
            return area === undefined ? [] : [[area.id, area.folders.map(accessFolder)] as const];
        }),
    );

/** A value with the lists it keeps under `areas` and `edit` naming folders; the same object when neither named an area. */
const turned = (value: JsonValue, areas: Folders): JsonValue => {
    if (!isObject(value)) {
        return value;
    }
    const next: Record<string, JsonValue> = { ...value };
    let moved = false;
    for (const field of ["areas", "edit"]) {
        const list = value[field];
        if (isList(list) && list.some((entry) => typeof entry === "string" && areas.has(entry))) {
            next[field] = [...new Set(list.flatMap((entry): readonly JsonValue[] => (typeof entry === "string" ? (areas.get(entry) ?? [entry]) : [entry])))];
            moved = true;
        }
    }
    return moved ? next : value;
};

/** A conversation's record with its own fence and each queued message's turned. */
const turnedRecord = (record: JsonValue, areas: Folders): JsonValue => {
    if (!isObject(record)) {
        return record;
    }
    const queue = record["queue"];
    const items = isObject(queue) ? queue["items"] : undefined;
    const next: Record<string, JsonValue> = { ...record };
    if (record["identity"] !== undefined) {
        next["identity"] = turned(record["identity"], areas);
    }
    if (isObject(queue) && isList(items)) {
        next["queue"] = { ...queue, items: items.map((item) => turned(item, areas)) };
    }
    return next;
};

const turnConversations = (path: string, areas: Folders): void => {
    const db = openSqlite(path);
    try {
        const write = db.prepare("UPDATE conversation SET record = ? WHERE id = ?");
        for (const { id, record } of db.prepare("SELECT id, record FROM conversation WHERE record LIKE '%\"areas\":%'").all() as { id: string; record: string }[]) {
            const next = JSON.stringify(turnedRecord(parseJsonOr(record, null), areas));
            if (next !== record) {
                write.run(next, id);
            }
        }
    } finally {
        db.close();
    }
};

export const areasToFoldersStep = defineStep({
    // After the steps that build the conversations database and file a role card's limits as an access, by its id.
    id: "workspace-areas-to-folders",
    describe: "writes the folders of each named area into every access and conversation that named it, and deletes the file the areas were kept in",
    plan: async ({ roots, read, kind }) => {
        const files = [AREAS, FORMER_AREAS].map((path) => join(roots.workspace, path));
        const texts = await Promise.all(files.map(async (path) => await read(path)));
        const standing = files.filter((_, at) => texts[at] !== undefined);
        const text = texts.find((one) => one !== undefined);
        if (text === undefined) {
            return undefined;
        }
        const areas = areasIn(text);
        const writes = new Map<string, string | undefined>(standing.map((path) => [path, undefined]));
        const changes = ["deletes the file the named areas were kept in"];
        const membersPath = join(roots.history, membersDocument.path);
        const members = parseJsonOr((await read(membersPath)) ?? "", undefined);
        if (isObject(members) && isList(members["members"])) {
            const rows = members["members"].map((row) => turned(row, areas));
            if (JSON.stringify(rows) !== JSON.stringify(members["members"])) {
                writes.set(membersPath, `${JSON.stringify({ ...members, members: rows }, null, 2)}\n`);
                changes.push("writes their folders on the roster");
            }
        }
        const profilesPath = join(roots.history, accessProfilesDocument.path);
        const profiles = parseJsonOr((await read(profilesPath)) ?? "", undefined);
        if (isList(profiles)) {
            const entries = profiles.map((entry) => turned(entry, areas));
            if (JSON.stringify(entries) !== JSON.stringify(profiles)) {
                writes.set(profilesPath, `${JSON.stringify(entries, null, 2)}\n`);
                changes.push("writes their folders on the shared accesses");
            }
        }
        const db = conversationsDbPath(roots.history);
        if (areas.size === 0 || (await kind(db)) !== "file") {
            return { changes, writes };
        }
        return {
            changes: [...changes, "writes their folders on the conversations born inside them"],
            writes,
            touches: [db, `${db}-wal`, `${db}-shm`],
            effect: async () => turnConversations(db, areas),
        };
    },
});
