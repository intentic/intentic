import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { createLogger } from "../logger.js";
import type { AppStateRootSpec } from "./app-state-roots.js";
import { type AppState, createAppState } from "./app-state.js";
import { holdersOf, type ProcessFiles, readOpenFiles } from "./open-files.js";
import type { SnapshotManifest } from "./snapshot-store.js";

// A browser root with one profile and an app-settings root, snapshotted, damaged and restored on the real filesystem.

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const HISTORY = randomBytes(64 * 1024);

let dir: string;
let browser: string;
let config: string;
let store: string;
let specs: AppStateRootSpec[];
let held: ProcessFiles[];
let appState: AppState;

const write = async (path: string, content: string | Buffer, mtime?: number): Promise<void> => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
    if (mtime !== undefined) {
        await utimes(path, mtime, mtime);
    }
};

// What a snapshot's manifest lists: every path of it, and the copy in `objects/` each file is.
const manifestOf = async (id: string): Promise<SnapshotManifest> => JSON.parse(await readFile(join(store, "snapshots", id, "manifest.json"), "utf8"));
const listed = async (id: string): Promise<Map<string, string | undefined>> =>
    new Map((await manifestOf(id)).entries.map((entry) => [`${entry.root}/${entry.path}`, entry.object]));
const objects = async (): Promise<string[]> => (await readdir(join(store, "objects"))).toSorted();

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "intentic-app-state-"));
    browser = join(dir, "browser");
    config = join(dir, "config");
    store = join(dir, "history", "app-state");
    specs = [
        { id: "browser", path: browser, about: "profiles", onlyDirsHolding: "Local State" },
        { id: "config", path: config, about: "settings", skipTop: new Set(["opencode"]) },
    ];
    held = [];
    appState = createAppState({ store, specs, logger, openFiles: async () => held });
    await write(join(browser, "_own", "Local State"), "{}");
    await write(join(browser, "_own", "Default", "Preferences"), '{"homepage":"a"}', 1_000_000);
    await write(join(browser, "_own", "Default", "History"), HISTORY, 1_000_000);
    await write(join(browser, "_own", "GPUCache", "data_0"), "cache");
    await symlink("host-123", join(browser, "_own", "SingletonLock"));
    // Not a profile (no Local State) and a store file at the top: the daemon's, not taken.
    await write(join(browser, "_history", "visits.json"), "[]");
    await write(join(browser, "identity.passkeys.json"), "[]");
    await write(join(config, "app", "settings.ini"), "theme=dark\n", 1_000_000);
    await symlink("settings.ini", join(config, "app", "current"));
    await write(join(config, "opencode", "opencode.db"), "agent");
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe("app-state snapshots on disk", () => {
    test("snapshot, damage, restore, and undo the restore", async () => {
        const first = await appState.take("manual");
        expect(first.fresh).toBe(true);
        expect(first.snapshot.roots).toEqual([
            { id: "browser", files: 3, bytes: 2 + 16 + HISTORY.length },
            { id: "config", files: 1, bytes: 11 },
        ]);
        // Caches, locks, the daemon's stores and a tool's folder stay out.
        const taken = await listed(first.snapshot.id);
        expect([...taken.keys()].toSorted()).toEqual([
            "browser/_own",
            "browser/_own/Default",
            "browser/_own/Default/History",
            "browser/_own/Default/Preferences",
            "browser/_own/Local State",
            "config/app",
            "config/app/current",
            "config/app/settings.ini",
        ]);

        // Nothing changed: no second copy.
        expect(await appState.take("manual")).toMatchObject({ fresh: false, snapshot: { id: first.snapshot.id } });

        await write(join(browser, "_own", "Default", "Preferences"), '{"homepage":"b"}', 2_000_000);
        const second = (await appState.take("turn", { conversationId: "c1" })).snapshot;
        expect(second).toMatchObject({ trigger: "turn", conversationId: "c1", wrote: 16 });
        // The unchanged files are the first snapshot's copies, and the changed Preferences the one file written.
        const now = await listed(second.id);
        expect([...now].filter(([path, object]) => taken.get(path) !== object).map(([path]) => path)).toEqual(["browser/_own/Default/Preferences"]);
        expect(await objects()).toHaveLength(5);

        // The damage a turn could do: a profile folder gone, settings overwritten, a file added, a link turned around.
        await rm(join(browser, "_own", "Default"), { recursive: true });
        await write(join(config, "app", "settings.ini"), "garbage");
        await write(join(config, "app", "new.txt"), "x");
        await rm(join(config, "app", "current"));
        await symlink("new.txt", join(config, "app", "current"));

        // An app holding the profile open blocks it, and nothing changes.
        held = [{ pid: 4242, command: "chrome", paths: [join(browser, "_own", "Local State")] }];
        expect(await appState.restore({ id: second.id })).toEqual({ outcome: "blocked", holders: [{ pid: 4242, command: "chrome", path: join(browser, "_own", "Local State") }] });
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("garbage");
        const dry = await appState.restore({ id: second.id, dryRun: true });
        expect(dry).toMatchObject({ outcome: "planned", holders: [{ pid: 4242 }] });
        expect(dry.outcome === "planned" && dry.changes.find((change) => change.root === "config")).toMatchObject({ write: 2, remove: 2 });

        held = [];
        const restored = await appState.restore({ id: second.id });
        expect(restored.outcome).toBe("restored");
        expect(await readFile(join(browser, "_own", "Default", "Preferences"), "utf8")).toBe('{"homepage":"b"}');
        expect(await readFile(join(browser, "_own", "Default", "History"))).toEqual(HISTORY);
        expect((await lstat(join(browser, "_own", "Default", "History"))).mtimeMs).toBe(1_000_000_000);
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("theme=dark\n");
        expect(await readlink(join(config, "app", "current"))).toBe("settings.ini");
        expect(await readdir(join(config, "app"))).toEqual(expect.not.arrayContaining(["new.txt"]));
        // What a snapshot leaves out a restore leaves alone.
        expect(await readFile(join(browser, "_own", "GPUCache", "data_0"), "utf8")).toBe("cache");
        expect(await readFile(join(config, "opencode", "opencode.db"), "utf8")).toBe("agent");
        expect(await readFile(join(browser, "identity.passkeys.json"), "utf8")).toBe("[]");

        // The restore snapshotted what it replaced, so it is undone the same way.
        const safety = restored.outcome === "restored" ? restored.safety : "";
        expect((await appState.list()).snapshots.find((snapshot) => snapshot.id === safety)).toMatchObject({ trigger: "restore" });
        expect((await appState.restore({ id: safety })).outcome).toBe("restored");
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("garbage");
        expect(await readlink(join(config, "app", "current"))).toBe("new.txt");
        await expect(lstat(join(browser, "_own", "Default"))).rejects.toThrow();
    });

    test("restoring one root leaves the others as they are", async () => {
        const { snapshot } = await appState.take("manual");
        await write(join(config, "app", "settings.ini"), "garbage");
        await write(join(browser, "_own", "Default", "Preferences"), "garbage", 3_000_000);
        expect(await appState.restore({ id: snapshot.id, roots: ["config"] })).toMatchObject({ outcome: "restored", changes: [{ root: "config", write: 1 }] });
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("theme=dark\n");
        expect(await readFile(join(browser, "_own", "Default", "Preferences"), "utf8")).toBe("garbage");
        await expect(appState.restore({ id: snapshot.id, roots: ["nope"] })).rejects.toThrow(/holds no root nope/u);
        await expect(appState.restore({ id: "missing" })).rejects.toThrow(/no app-state snapshot missing/u);
    });

    test("retention removes the snapshots it drops from disk, and a restart reads the rest back", async () => {
        let clock = Date.parse("2026-12-07T12:00:00Z");
        const policy = { recent: 2, hourlyHours: 0, dailyDays: 0, maxBytes: 1024 ** 3 };
        const kept = createAppState({ store, specs, logger, openFiles: async () => [], policy, now: () => clock });
        const ids: string[] = [];
        for (const homepage of ["a", "b", "c"]) {
            clock += 60_000;
            await write(join(browser, "_own", "Default", "Preferences"), homepage, clock / 1000);
            ids.push((await kept.take("turn")).snapshot.id);
        }
        // Old snapshots go after the capture that outdated them has answered; a list waits for that.
        await kept.list();
        expect((await readdir(join(store, "snapshots"))).toSorted()).toEqual(ids.slice(1));
        const reread = createAppState({ store, specs, logger, openFiles: async () => [], policy, now: () => clock });
        expect((await reread.list()).snapshots.map((snapshot) => snapshot.id)).toEqual(ids.slice(1).toReversed());
        // The dropped snapshot's own Preferences went with it, and every copy the kept ones name stayed.
        const named = await Promise.all(ids.slice(1).map(async (id) => [...(await listed(id)).values()].filter((object) => object !== undefined)));
        expect(await objects()).toEqual([...new Set(named.flat())].toSorted());
        expect(await objects()).toHaveLength(5);
        await write(join(browser, "_own", "Default", "Preferences"), "garbage", 9_000_000);
        await rm(join(browser, "_own", "Default", "History"));
        expect(await reread.restore({ id: ids[1] ?? "" })).toMatchObject({ outcome: "restored" });
        expect(await readFile(join(browser, "_own", "Default", "Preferences"), "utf8")).toBe("b");
        expect(await readFile(join(browser, "_own", "Default", "History"))).toEqual(HISTORY);
    });

    test("restoring the oldest snapshot works though its own safety snapshot pushes it past retention", async () => {
        let clock = Date.parse("2026-12-07T12:00:00Z");
        const kept = createAppState({
            store,
            specs,
            logger,
            openFiles: async () => [],
            policy: { recent: 1, hourlyHours: 0, dailyDays: 0, maxBytes: 1024 ** 3 },
            now: () => (clock += 1_000),
        });
        const { snapshot } = await kept.take("turn");
        await write(join(config, "app", "settings.ini"), "garbage");
        expect(await kept.restore({ id: snapshot.id })).toMatchObject({ outcome: "restored" });
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("theme=dark\n");
        expect((await kept.list()).snapshots.map((left) => left.trigger)).toEqual(["restore"]);
    });

    test("a copy somebody removed from the store is made again by the next snapshot", async () => {
        const first = (await appState.take("manual")).snapshot;
        const gone = (await listed(first.id)).get("browser/_own/Default/History") ?? "";
        await rm(join(store, "objects", gone));
        await write(join(config, "app", "settings.ini"), "changed");
        const second = (await appState.take("manual")).snapshot;
        expect((await listed(second.id)).get("browser/_own/Default/History")).not.toBe(gone);
        await rm(join(browser, "_own", "Default", "History"));
        expect(await appState.restore({ id: second.id })).toMatchObject({ outcome: "restored" });
        expect(await readFile(join(browser, "_own", "Default", "History"))).toEqual(HISTORY);
    });

    test("a restart clears the copies a crash left, unless a snapshot could not be read", async () => {
        const { snapshot } = await appState.take("manual");
        const before = await objects();
        await write(join(store, "objects", "a-capture-cut-short"), "half");
        // A manifest that reads as torn may name any of them.
        await write(join(store, "snapshots", "torn", "manifest.json"), "{");
        const restart = () => createAppState({ store, specs, logger, openFiles: async () => [] });
        expect((await restart().list()).snapshots.map((left) => left.id)).toEqual([snapshot.id]);
        expect(await objects()).toHaveLength(before.length + 1);
        await rm(join(store, "snapshots", "torn"), { recursive: true });
        await restart().list();
        expect(await objects()).toEqual(before);
    });

    test("a snapshot taken as a tree of its own is listed, carried on from and restored", async () => {
        // As a daemon before 2026-12-22 wrote it: the files under `tree/`, no `object` in the manifest.
        const id = "20261207T120000Z-old1";
        const at = (root: string, path: string) => join(store, "snapshots", id, "tree", root, path);
        await mkdir(join(at("browser", "_own"), "Default"), { recursive: true });
        await mkdir(at("config", "app"), { recursive: true });
        const paths = [
            ["browser", "_own/Local State"],
            ["browser", "_own/Default/Preferences"],
            ["browser", "_own/Default/History"],
            ["config", "app/settings.ini"],
        ] as const;
        const { entries } = await appState.take("manual").then(({ snapshot }) => manifestOf(snapshot.id));
        for (const [root, path] of paths) {
            await copyFile(join(root === "browser" ? browser : config, path), at(root, path));
        }
        const old = await Promise.all(
            entries.map(async ({ object: _none, ...entry }) => ({
                ...entry,
                ino: entry.kind === "file" ? (await lstat(at(entry.root, entry.path))).ino : 0,
            })),
        );
        for (const other of await readdir(join(store, "snapshots"))) {
            if (other !== id) {
                await rm(join(store, "snapshots", other), { recursive: true });
            }
        }
        const takenAt = Date.parse("2026-12-07T12:00:00Z");
        await write(
            join(store, "snapshots", id, "manifest.json"),
            JSON.stringify({
                version: 1,
                id,
                takenAt,
                trigger: "turn",
                roots: specs.map((spec) => ({ id: spec.id, path: spec.path })),
                entries: old,
                wrote: 1,
                unsettled: [],
            }),
        );

        let clock = takenAt;
        const upgraded = createAppState({
            store,
            specs,
            logger,
            openFiles: async () => [],
            policy: { recent: 2, hourlyHours: 0, dailyDays: 0, maxBytes: 1024 ** 3 },
            now: () => (clock += 1_000),
        });
        // Nothing changed since: the old snapshot is still the newest.
        expect(await upgraded.take("turn")).toMatchObject({ fresh: false, snapshot: { id } });
        await write(join(config, "app", "settings.ini"), "changed");
        const next = (await upgraded.take("turn")).snapshot;
        // Only the changed file was read; the rest are the old snapshot's copies under a name that outlives it.
        expect(next.wrote).toBe(7);
        expect((await lstat(join(store, "objects", (await listed(next.id)).get("browser/_own/Default/History") ?? ""))).ino).toBe(
            (await lstat(at("browser", "_own/Default/History"))).ino,
        );
        await rm(join(browser, "_own", "Default"), { recursive: true });
        expect(await upgraded.restore({ id })).toMatchObject({ outcome: "restored" });
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("theme=dark\n");
        expect(await readFile(join(browser, "_own", "Default", "History"))).toEqual(HISTORY);
        // The old tree goes with its snapshot, and what followed it still restores whole.
        await write(join(config, "app", "settings.ini"), "again");
        await upgraded.take("turn");
        expect((await upgraded.list()).snapshots.some((left) => left.id === id)).toBe(false);
        expect(existsSync(join(store, "snapshots", id))).toBe(false);
    });

    test("turns starting together share one capture", async () => {
        await Promise.all([appState.beforeTurn("a"), appState.beforeTurn("b"), appState.beforeTurn("c")]);
        expect((await appState.list()).snapshots).toHaveLength(1);
    });

    test("a daemon that does not own the store lists it, takes nothing before its turns, and refuses take and restore", async () => {
        const { snapshot } = await appState.take("manual");
        await write(join(store, "incoming", "half-built"), "the owner's capture in progress");
        const guest = createAppState({ store, specs, logger, openFiles: async () => [], notOwner: async () => "a guest" });
        await write(join(config, "app", "settings.ini"), "changed");
        await guest.beforeTurn("g");
        expect((await guest.list()).snapshots.map(({ id }) => id)).toEqual([snapshot.id]);
        await expect(guest.take("manual")).rejects.toThrow(/a guest/u);
        await expect(guest.restore({ id: snapshot.id })).rejects.toThrow(/a guest/u);
        // The owner's capture in progress is left where it is, and the live state as the guest found it.
        expect(await readFile(join(store, "incoming", "half-built"), "utf8")).toBe("the owner's capture in progress");
        expect(await readFile(join(config, "app", "settings.ini"), "utf8")).toBe("changed");
    });

    test("a real process holding a file under a root is found in /proc", async () => {
        const file = join(browser, "_own", "Default", "History");
        const child = spawn("tail", ["-f", file], { stdio: "ignore" });
        try {
            await waitFor(async () =>
                expect(holdersOf(await readOpenFiles(), (path) => path.startsWith(`${browser}/`))).toContainEqual({ pid: child.pid ?? -1, command: "tail", path: file }),
            );
        } finally {
            child.kill();
        }
    });
});
