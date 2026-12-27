import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { openSqlite } from "@intentic/base/sqlite";
import pino from "pino";
import { membersDocument } from "../auth/auth.js";
import { accessProfilesDocument } from "../auth/principals/access-profiles-store.js";
import { conversationsDbPath } from "../store/conversations-db.js";
import { convergeState, resetStateStatus, type StateRoots } from "../store/evolution/state-convergence.js";
import { clearNewestRun } from "../store/newest-run.js";
import { areasToFoldersStep } from "./areas-to-folders-step.js";

// Whoever named an area is held to the folders it had, on the roster, in the shared accesses and on every conversation
// born inside it; the file the areas were kept in goes. Nobody reaches more than they did.

const logger = pino({ level: "silent" });
const made: string[] = [];

const volumes = async (): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "areas-to-folders-"));
    made.push(base);
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    return roots;
};

afterEach(async () => {
    clearNewestRun();
    resetStateStatus();
    await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const converge = (roots: StateRoots) => convergeState({ roots, version: "1.481.0", logger, mayWrite: true, documents: [], steps: [areasToFoldersStep] });

const put = async (path: string, value: unknown): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(value, undefined, 2)}\n`);
};
const json = async (path: string): Promise<JsonValue> => parseJsonOr(await readFile(path, "utf8"), null);

const paths = (roots: StateRoots) => ({
    areas: join(roots.workspace, ".intentic", "config", "areas.json"),
    slices: join(roots.workspace, ".intentic", "config", "slices.json"),
    members: join(roots.history, membersDocument.path),
    profiles: join(roots.history, accessProfilesDocument.path),
});

const AREAS = [
    { id: "support", label: "Support", folders: ["support", "./docs/help/"] },
    { id: "web", folders: ["web"] },
];

const conversations = (roots: StateRoots, records?: Readonly<Record<string, unknown>>): Record<string, JsonValue> => {
    const db = openSqlite(conversationsDbPath(roots.history));
    if (records !== undefined) {
        db.exec("CREATE TABLE conversation (id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT");
    }
    try {
        for (const [id, record] of Object.entries(records ?? {})) {
            db.prepare("INSERT INTO conversation (id, record) VALUES (?, ?)").run(id, JSON.stringify(record));
        }
        const rows = db.prepare("SELECT id, record FROM conversation").all() as { id: string; record: string }[];
        return Object.fromEntries(rows.map(({ id, record }) => [id, parseJsonOr(record, null)]));
    } finally {
        db.close();
    }
};

test("every access that named an area names its folders, and the areas file goes", async () => {
    const roots = await volumes();
    const at = paths(roots);
    await put(at.areas, AREAS);
    await put(at.members, {
        members: [
            { email: "fay@example.com", tier: "guest", areas: ["support"] },
            { email: "eli@example.com", tier: "writer", agents: "off", edit: ["web", "support"], future: "kept" },
            { email: "max@example.com", tier: "maintainer" },
            // An area deleted under its holder admitted nothing, and goes on admitting nothing.
            { email: "lost@example.com", tier: "viewer", areas: ["gone"] },
            { email: "none@example.com", tier: "viewer", areas: [] },
        ],
    });
    await put(at.profiles, [{ id: "help", areas: ["support", "web"], edit: "none" }, { id: "open" }]);
    await converge(roots);

    expect(existsSync(at.areas)).toBe(false);
    expect(await json(at.members)).toEqual({
        members: [
            { email: "fay@example.com", tier: "guest", areas: ["support/", "docs/help/"] },
            { email: "eli@example.com", tier: "writer", agents: "off", edit: ["web/", "support/", "docs/help/"], future: "kept" },
            { email: "max@example.com", tier: "maintainer" },
            { email: "lost@example.com", tier: "viewer", areas: ["gone"] },
            { email: "none@example.com", tier: "viewer", areas: [] },
        ],
    });
    expect(await json(at.profiles)).toEqual([{ id: "help", areas: ["support/", "docs/help/", "web/"], edit: "none" }, { id: "open" }]);
});

test("a conversation keeps the fence it was born with, and so does each message waiting in it", async () => {
    const roots = await volumes();
    await put(paths(roots).areas, AREAS);
    const open = { id: "open", identity: { startedBy: "ada@example.com" }, queue: { items: [{ text: "areas" }] } };
    conversations(roots, {
        fenced: { id: "fenced", identity: { areas: ["support"], startedBy: "fay@example.com" }, queue: { paused: true, items: [{ text: "hi", areas: ["web"] }, { text: "ho" }] } },
        open,
        orphan: { id: "orphan", identity: { areas: ["gone"] } },
    });
    await converge(roots);

    expect(conversations(roots)).toEqual({
        fenced: {
            id: "fenced",
            identity: { areas: ["support/", "docs/help/"], startedBy: "fay@example.com" },
            queue: { paused: true, items: [{ text: "hi", areas: ["web/"] }, { text: "ho" }] },
        },
        open,
        orphan: { id: "orphan", identity: { areas: ["gone"] } },
    });
});

test("a file put back by a backup is taken away again and turns nothing a second time", async () => {
    const roots = await volumes();
    const at = paths(roots);
    await put(at.slices, AREAS);
    await put(at.members, { members: [{ email: "fay@example.com", tier: "viewer", areas: ["web"] }] });
    await converge(roots);
    const once = await json(at.members);
    expect(once).toEqual({ members: [{ email: "fay@example.com", tier: "viewer", areas: ["web/"] }] });

    clearNewestRun();
    resetStateStatus();
    // Another list under the same id: what a holder was given is their own now, so nothing here reaches it.
    await put(at.areas, [{ id: "web", folders: ["finance"] }]);
    await converge(roots);
    expect(existsSync(at.areas)).toBe(false);
    expect(await json(at.members)).toEqual(once);
});
