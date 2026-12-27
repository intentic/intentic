import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { carry, LISTING, removeEnds } from "./app-kind.testing.js";
import { sandboxWith, type TestSandbox } from "./apps/linux-apps.testing.js";

afterEach(removeEnds);

const DISCORD = { package: "discord", name: "Discord", version: "2" };
// From a .deb of somebody's site: no catalog and no maker's list has it.
const SKETCHER = { package: "sketcher", name: "Sketcher", version: "2" };

const put = async (sandbox: TestSandbox, path: string, text: string): Promise<string> => {
    const file = join(sandbox.end.home, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
};
const read = async (sandbox: TestSandbox, path: string): Promise<string | undefined> =>
    await readFile(join(sandbox.end.home, path), "utf8").catch(() => undefined);
const listed = async (sandbox: TestSandbox, id: string) => (await sandbox.kind.list(LISTING)).find((item) => item.id === id);
const printed = async (sandbox: TestSandbox, id: string) => (await sandbox.kind.measure?.(id, LISTING))?.fingerprint;

const withDiscord = async (): Promise<TestSandbox> => {
    const sandbox = await sandboxWith(DISCORD);
    await put(sandbox, ".config/discord/Local Storage/leveldb/000003.log", "token");
    await put(sandbox, ".config/discord/Cache/data_0", "cached");
    await put(sandbox, ".config/discord/logs/run.log", "a line");
    // What it downloaded itself, with its own record of it.
    await put(sandbox, ".config/discord/app-1.0.177/Discord", "the program");
    await put(sandbox, ".config/discord/installer.db", "1.0.177");
    await put(sandbox, ".config/discord/blob_storage/1/a", "blob");
    await symlink("/proc/1", join(sandbox.end.home, ".config/discord/SingletonLock"));
    await put(sandbox, ".config/other/settings.json", "another app's");
    return sandbox;
};

test("an app from its maker arrives installed, with its sign-in and none of its caches, and both sides then read the same", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    expect(await listed(from, "app:discord")).toMatchObject({ label: "Discord", credentials: true });
    const { packed, place, said } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
    expect(packed.trees.map(({ name }) => name)).not.toContain("program.deb");
    const placed = await place();

    expect(placed.app).toBe("debian:discord");
    expect(placed.next).toBe(undefined);
    // What its maker has now, by its name, which this sandbox's environment then installs too.
    expect(to.installed.get("discord")?.version).toBe("3");
    expect([...to.declared]).toEqual(["discord"]);
    expect(await read(to, ".config/discord/Local Storage/leveldb/000003.log")).toBe("token");
    expect(await readdir(join(to.end.home, ".config/discord"))).toEqual(["Local Storage"]);
    expect(existsSync(join(to.end.home, ".config/other"))).toBe(false);
    expect(said).toContain("Installing Discord");
    expect(await printed(to, "app:discord")).toBe((await printed(from, "app:discord")) ?? "");
    expect(existsSync(join(from.end.history, "copies/packing"))).toBe(true);
    expect(await readdir(join(from.end.history, "copies/packing"))).toEqual([]);

    await put(to, ".config/discord/Preferences", "changed here");
    expect(await printed(to, "app:discord")).not.toBe(await printed(from, "app:discord"));
});

test("undoing takes out the app the copy installed with its data", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    const placed = await (await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord")).place();
    await to.kind.undo?.("app:discord", placed.undo);
    expect([...to.installed.keys()]).toEqual([]);
    expect(existsSync(join(to.end.home, ".config/discord"))).toBe(false);
});

test("over an app that is here and runs, it is closed first, and undoing brings back what was here", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith(DISCORD)];
    await put(to, ".config/discord/Local Storage/leveldb/000003.log", "mine");
    to.running.add("discord");
    to.stubborn.add("discord");
    const { place, said } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
    const placed = await place();
    expect(said).toContain("Closing Discord");
    expect([...to.running]).toEqual([]);
    expect(to.calls.filter((call) => call.startsWith("install"))).toEqual([]);
    expect(await read(to, ".config/discord/Local Storage/leveldb/000003.log")).toBe("token");

    // A run after a crash, once everything was moved, changes nothing, and the undo still knows what was here first.
    const again = await place();
    expect(await read(to, ".config/discord/Local Storage/leveldb/000003.log")).toBe("token");
    expect(again.undo).toEqual(placed.undo);
    await to.kind.undo?.("app:discord", again.undo);
    expect(await read(to, ".config/discord/Local Storage/leveldb/000003.log")).toBe("mine");
    expect([...to.installed.keys()]).toEqual(["discord"]);
});

test("one that came here since the person looked is left alone, and a run after a crash knows its own work from that", async () => {
    const [from, taken, free] = [await withDiscord(), await sandboxWith(DISCORD), await sandboxWith()];
    await put(taken, ".config/discord/Preferences", "mine");
    await expect((await carry(from.kind, { kind: taken.kind, end: taken.end }, "app:discord")).place(undefined, false)).rejects.toThrow(
        /after you looked/u,
    );
    expect(await read(taken, ".config/discord/Preferences")).toBe("mine");

    const { place } = await carry(from.kind, { kind: free.kind, end: free.end }, "app:discord");
    await place(undefined, false);
    expect((await place(undefined, false)).app).toBe("debian:discord");
    expect(await read(free, ".config/discord/Local Storage/leveldb/000003.log")).toBe("token");
});

test("an older one here is brought up to the version its settings were written by", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith({ ...DISCORD, version: "1" })];
    await (await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord")).place();
    expect(to.installed.get("discord")?.version).toBe("3");
});

test("without credentials it arrives installed and empty, and says to sign in", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord", false);
    expect(packed.trees).toEqual([]);
    expect((await place()).next).toEqual({ kind: "sign-in" });
    expect(to.installed.has("discord")).toBe(true);
    expect(existsSync(join(to.end.home, ".config/discord"))).toBe(false);
});

test("a package Debian has goes by its name, and one with nothing to sign in to keeps its settings either way", async () => {
    const [from, to] = [await sandboxWith({ package: "gimp", name: "GIMP" }), await sandboxWith()];
    await put(from, ".config/GIMP/3.0/gimprc", "dark");
    expect(await listed(from, "app:gimp")).toMatchObject({ credentials: false });
    const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:gimp", false);
    expect(packed.document).toMatchObject({ program: { how: "package", name: "gimp" } });
    expect((await place()).next).toBe(undefined);
    expect([...to.declared]).toEqual(["gimp"]);
    expect(await read(to, ".config/GIMP/3.0/gimprc")).toBe("dark");
});

test("a sign-in that works on one computer stays there, and the app says to sign in again", async () => {
    const [from, to] = [await sandboxWith({ package: "signal-desktop", name: "Signal" }), await sandboxWith()];
    await put(from, ".config/Signal/config.json", "its key");
    const item = await listed(from, "app:signal");
    expect(item).toMatchObject({ signInAgain: true });
    const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:signal");
    expect(JSON.stringify(packed.trees)).not.toContain("Signal");
    expect((await place()).next).toMatchObject({ kind: "sign-in", note: expect.stringContaining("phone") });
});

test("a .deb nothing has by name arrives as the file it was installed from, and an update of the sandbox brings it back", async () => {
    const [from, to] = [await sandboxWith(SKETCHER), await sandboxWith()];
    await put(from, ".config/sketcher/settings", "theirs");
    const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:sketcher");
    expect(packed.document).toMatchObject({ program: { how: "deb", name: "sketcher", version: "2" } });
    const placed = await place();
    expect(to.installed.get("sketcher")).toEqual(SKETCHER);

    const updates = { say: () => undefined, wait: async () => undefined };
    await to.updated();
    expect([...to.installed.keys()]).toEqual([]);
    await to.linux.restore(updates);
    expect(to.installed.get("sketcher")).toEqual(SKETCHER);
    // Copied on from here, it goes as that same file.
    expect((await carry(to.kind, { kind: from.kind, end: from.end }, "app:sketcher")).packed.trees[0]?.from).toContain("app-installs/sketcher.deb");
    expect((await to.kind.measure?.("app:sketcher", LISTING))?.bytes).toBe("theirs".length + JSON.stringify(SKETCHER).length);

    await to.kind.undo?.("app:sketcher", placed.undo);
    await to.updated();
    await to.linux.restore(updates);
    expect([...to.installed.keys()]).toEqual([]);
});

test("steps somebody wrote for an app that comes by its name stay behind, for its name is enough", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    from.steps.set("discord", "RUN install discord");
    expect((await listed(from, "app:discord"))?.buildSteps).toBe(undefined);
    await (await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord")).place();
    expect(to.steps.size).toBe(0);
});

test("a package waits for a build of the same copy only where the build would drop it", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    const { packed } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
    expect(await to.kind.after?.("app:discord", packed.document)).toEqual([]);
    to.old.device = true;
    expect(await to.kind.after?.("app:discord", packed.document)).toEqual(["environment"]);
});

const byHand = async (): Promise<TestSandbox> => {
    const sandbox = await sandboxWith({ package: "painter", name: "Painter", byHand: true });
    await put(sandbox, ".config/painter/settings", "theirs");
    return sandbox;
};

test("an app only the environment's steps make has its settings put in place, and comes itself with the rebuild", async () => {
    const [from, to] = [await byHand(), await sandboxWith()];
    from.steps.set("painter", "RUN make painter");
    expect(await listed(from, "app:painter")).toMatchObject({ buildSteps: true });
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:painter");
    const placed = await place();
    expect(placed.app).toBe(undefined);
    expect(placed.next).toMatchObject({ kind: "rebuild", note: expect.stringContaining("comes with the next rebuild") });
    expect(to.steps.get("painter")).toBe("RUN make painter");
    expect(await read(to, ".config/painter/settings")).toBe("theirs");
    await to.kind.undo?.("app:painter", placed.undo);
    expect(to.steps.size).toBe(0);
    expect(existsSync(join(to.end.home, ".config/painter"))).toBe(false);
});

test("steps the page did not name before the copy wait for the owner's yes", async () => {
    const [from, to] = [await byHand(), await sandboxWith()];
    from.steps.set("painter", "RUN make painter");
    const placed = await (await carry(from.kind, { kind: to.kind, end: to.end }, "app:painter")).place(undefined, true, false);
    expect(to.steps.get("painter")).toBe("waiting: RUN make painter");
    expect(placed.next).toMatchObject({ kind: "rebuild", note: expect.stringContaining("once its build steps are approved") });
});

test("an app that nothing here can install says so, and changes nothing", async () => {
    const [from, to] = [await byHand(), await sandboxWith()];
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:painter");
    await expect(place()).rejects.toThrow("nothing says where it came from");
    expect(existsSync(join(to.end.home, ".config/painter"))).toBe(false);
});

test("a program that has the app's settings open here is closed first, whatever it is called", async () => {
    const [from, to] = [await withDiscord(), await withDiscord()];
    const open = await put(to, ".config/discord/Preferences", "{}");
    const program = spawn("sh", ["-c", 'exec 3>>"$1"; echo ready; exec sleep 30', "sh", open], { stdio: ["ignore", "pipe", "ignore"] });
    try {
        const ended = new Promise((resolve) => program.once("exit", resolve));
        await new Promise((resolve) => program.stdout.once("data", resolve));
        to.programs.add(program.pid ?? 0);
        const { place, said } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
        await place(undefined, true);
        await ended;
        expect(said).toContain("Closing Discord");
        expect(existsSync(open)).toBe(false);
    } finally {
        program.kill("SIGKILL");
    }
});

test("an install that fails leaves what was here as it was, in words for a person, and the next try goes through", async () => {
    const [from, to] = [await sandboxWith({ package: "missing-app", name: "Missing" }), await sandboxWith()];
    from.declared.add("missing-app");
    await put(from, ".config/missing-app/token", "theirs");
    await put(to, ".config/missing-app/token", "mine");
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:missing-app");
    await expect(place()).rejects.toThrow(/missing-app|Missing/u);
    expect(await read(to, ".config/missing-app/token")).toBe("mine");
    to.installed.set("missing-app", { package: "missing-app", name: "Missing" });
    await place();
    expect(await read(to, ".config/missing-app/token")).toBe("theirs");
});

test("a copy ended while it is put in place leaves nothing behind", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    const { place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
    const ending = new AbortController();
    ending.abort();
    await expect(place(ending.signal)).rejects.toThrow();
    expect([...to.installed.keys()]).toEqual([]);
    expect(existsSync(join(to.end.home, ".config/discord"))).toBe(false);
});

test("an app that is writing is copied as it stood at one moment, without closing it", async () => {
    const [from, to] = [await withDiscord(), await sandboxWith()];
    const pair = [await put(from, ".config/discord/a", "0"), await put(from, ".config/discord/b", "0")];
    // Holds a file open and writes both, one after the other, for a while.
    const writer = spawn(
        "sh",
        [
            "-c",
            'exec 3>>"$1"; echo ready; i=0; while [ $i -lt 40 ]; do i=$((i+1)); echo $i >"$1"; echo $i >"$2"; sleep 0.01; done; sleep 30',
            "sh",
            ...pair,
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
    );
    try {
        await new Promise((resolve) => writer.stdout.once("data", resolve));
        const { packed, place } = await carry(from.kind, { kind: to.kind, end: to.end }, "app:discord");
        expect(packed.trees.at(-1)?.from).toContain("copies/packing");
        await place();
        expect(await read(to, ".config/discord/a")).toBe((await read(to, ".config/discord/b")) ?? "");
        expect(await read(to, ".config/discord/Local Storage/leveldb/000003.log")).toBe("token");
        expect(writer.exitCode).toBe(null);
    } finally {
        writer.kill("SIGKILL");
    }
});

test("a copy that names a place that is not an app's is refused", async () => {
    const to = await sandboxWith(DISCORD);
    const base = { name: "Discord", entry: "discord", program: { how: "here" }, whole: [] };
    const placing = {
        id: "app:discord",
        tree: () => undefined,
        credentials: true,
        keep: async () => to.end.history,
        say: () => undefined,
        signal: LISTING.signal,
    };
    for (const piece of [
        { home: "config", name: "../.ssh" },
        { home: "config", name: "opencode" },
        { home: "root", name: "x" },
        { home: "data", name: ".." },
    ]) {
        await expect(to.kind.place({ ...placing, document: { ...base, pieces: [piece] } })).rejects.toThrow();
    }
    const program = { how: "folder", folder: "/opt/../etc", entry: "", architecture: "amd64" };
    await expect(to.kind.place({ ...placing, document: { ...base, program, pieces: [] } })).rejects.toThrow();
});

test("what is measured is what travels: its size without caches, and when it last changed", async () => {
    const from = await withDiscord();
    await utimes(join(from.end.home, ".config/discord/Local Storage/leveldb/000003.log"), 1_700_000_000, 1_700_000_000);
    expect(await from.kind.measure?.("app:discord", LISTING)).toMatchObject({ bytes: 5, changedAt: 1_700_000_000_000 });
});

test("an app that is one folder is put where its entry starts it from, and is known by that entry", async () => {
    const to = await sandboxWith();
    await put(to, "arrived/painter", "the program");
    const [folder, file] = [join(to.end.home, "opt/Painter"), join(to.end.home, "entries/painter.desktop")];
    const job = to.linux.installUnpacked({ name: "Painter", from: join(to.end.home, "arrived"), folder, entry: { file, text: "[Desktop Entry]\n" } });
    expect(await to.linux.follow(job.id, () => undefined)).toMatchObject({ phase: "done", key: "debian:painter" });
    expect(await readFile(join(folder, "painter"), "utf8")).toBe("the program");
    expect(await readFile(file, "utf8")).toBe("[Desktop Entry]\n");
});
