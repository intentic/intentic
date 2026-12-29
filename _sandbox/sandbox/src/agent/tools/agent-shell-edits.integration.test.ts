import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import { useCheckoutFeed } from "../../git/feed/checkout-feed.js";
import { newRepo, write } from "../../git/git.testing.js";
import { checkoutDirtyPaths, createShellEditTracker, type ShellEdit, turnShellEdits } from "./agent-shell-edits.js";

// Attribution by inode change across a command, against real files: a stat is what the tracker reads.

let root = "";
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "shell-edits-"));
});
afterEach(() => {
    useCheckoutFeed(undefined);
    observeGitCommands(() => undefined);
    rmSync(root, { recursive: true, force: true });
});

// The agent names the file one way and the daemon stats it another; the tracker reports the agent's name.
const edit = (name: string): ShellEdit => ({ onDisk: join(root, name), path: `/work/${name}` });

// Longer than the kernel's timestamp tick, so a write lands clearly before or after the command's start.
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 25));

test("a command is blamed for the files it wrote or renamed, once, and for none it left alone or deleted", async () => {
    for (const name of ["before.ts", "written.ts", "moving.ts", "gone.ts"]) {
        writeFileSync(join(root, name), "old");
    }
    // A rename keeps a file's mtime, so only its inode says when it was moved.
    utimesSync(join(root, "moving.ts"), 1_000, 1_000);
    const tracker = createShellEditTracker(async () => ["before.ts", "written.ts", "moved.ts", "gone.ts", "new.ts"].map(edit));
    // Nothing is attributed before a command started.
    expect(await tracker.changed()).toEqual([]);
    await tick();
    tracker.before();
    await tick();
    writeFileSync(join(root, "written.ts"), "new");
    writeFileSync(join(root, "new.ts"), "new");
    renameSync(join(root, "moving.ts"), join(root, "moved.ts"));
    rmSync(join(root, "gone.ts"));
    expect(await tracker.changed()).toEqual(["written.ts", "moved.ts", "new.ts"].map(edit));
    // The start is spent by the read that follows it.
    expect(await tracker.changed()).toEqual([]);
});

test("a dirty list that cannot be read attributes nothing", async () => {
    const failing = createShellEditTracker(async () => {
        throw new Error("git is not here");
    });
    failing.before();
    expect(await failing.changed()).toEqual([]);
});

// A workspace of a root repository and two nested ones, each with a file already dirty, and a feed whose counts the test
// moves: what a scan costs is told by the repositories git ran in.
const countedWorkspace = async () => {
    const [app, lib] = [join(root, "app"), join(root, "lib")];
    for (const dir of [root, app, lib]) {
        await newRepo(dir, { "a.ts": "one", "b.ts": "one" });
        await write(dir, { "a.ts": "two" });
    }
    const counts = new Map<string, number | undefined>([[root, 1], [app, 1], [lib, 1]]);
    useCheckoutFeed({ generation: async (dir) => counts.get(dir) });
    const ran = new Set<string>();
    observeGitCommands(({ dir }) => void ran.add(dir));
    // What `scan` answers for a command that did `work`, and where git ran for it.
    const command = async (scan: (since: number) => Promise<readonly string[]>, work: () => Promise<void> = async () => undefined) => {
        await tick();
        const since = Date.now();
        await tick();
        await work();
        ran.clear();
        return { edits: (await scan(since)).toSorted(), ran: [...ran].toSorted() };
    };
    // A write as netd counts it.
    const edits = (dir: string, files: Record<string, string>) => async (): Promise<void> => {
        await write(dir, files);
        counts.set(dir, (counts.get(dir) ?? 0) + 1);
    };
    return { app, lib, counts, command, edits };
};

test("a command nothing was written during asks git nothing, and one that wrote asks only the repository it wrote in", async () => {
    const { app, lib, command, edits } = await countedWorkspace();
    const scan = turnShellEdits(root, "/work");
    // Nobody looked at the counts before it began, so what stands dirty is judged by its time.
    expect(await command(scan)).toEqual({ edits: [], ran: [root, app, lib] });
    expect(await command(scan)).toEqual({ edits: [], ran: [] });
    // One already dirty, one that was not, and the one repository's rows by the agent's names.
    expect(await command(scan, edits(app, { "a.ts": "three", "b.ts": "two" }))).toEqual({ edits: ["/work/app/a.ts", "/work/app/b.ts"], ran: [app] });
    expect(await command(scan, edits(root, { "new.ts": "new" }))).toEqual({ edits: ["/work/new.ts"], ran: [root] });
    expect(await command(scan)).toEqual({ edits: [], ran: [] });
});

test("a command that ran beside another is judged by its own start, whichever of the two settles first", async () => {
    const { app, command, edits } = await countedWorkspace();
    const scan = turnShellEdits(root, "/work");
    await command(scan);
    await tick();
    const longSince = Date.now();
    const written = { edits: ["/work/app/b.ts"], ran: [app] };
    expect(await command(scan, edits(app, { "b.ts": "two" }))).toEqual(written);
    expect(await command(scan)).toEqual({ edits: [], ran: [] });
    // The counts stand still by now, and moved since this one began.
    expect(await scan(longSince)).toEqual(written.edits);
});

test("a repository nothing counts, or not always, is asked of git at every command", async () => {
    const { app, lib, counts, command } = await countedWorkspace();
    const scan = turnShellEdits(root, "/work");
    counts.set(lib, undefined);
    await command(scan);
    const uncounted = async (): Promise<void> => write(lib, { "b.ts": "two" });
    expect(await command(scan, uncounted)).toEqual({ edits: ["/work/lib/b.ts"], ran: [lib] });
    // Counted again at the number it had: what was written meanwhile is not in it.
    counts.set(lib, 1);
    expect(await command(scan)).toEqual({ edits: [], ran: [lib] });
    counts.set(lib, undefined);
    await command(scan);
    counts.set(lib, 1);
    expect((await command(scan, async () => write(lib, { "a.ts": "three" }))).edits).toEqual(["/work/lib/a.ts"]);
    useCheckoutFeed(undefined);
    expect(await command(scan)).toEqual({ edits: [], ran: [root, app, lib] });
    expect((await command(scan, async () => write(app, { "a.ts": "three" }))).edits).toEqual(["/work/app/a.ts"]);
});

test("the tracker leaves out what stood still too, and a list asked for without a moment is whole", async () => {
    const { command, edits, app } = await countedWorkspace();
    const dirty = checkoutDirtyPaths(root);
    const tracker = createShellEditTracker(async (since) => (await dirty(since)).map((path) => ({ onDisk: join(root, path), path })));
    const scan = async (): Promise<string[]> => (await tracker.changed()).map(({ path }) => path);
    const tracked = async (work?: () => Promise<void>) =>
        command(scan, async () => {
            tracker.before();
            await tick();
            await work?.();
        });
    await tracked();
    expect(await tracked()).toEqual({ edits: [], ran: [] });
    expect(await tracked(edits(app, { "b.ts": "two" }))).toEqual({ edits: ["app/b.ts"], ran: [app] });
    expect((await dirty()).toSorted()).toEqual(["a.ts", "app/a.ts", "app/b.ts", "lib/a.ts"]);
});
