import { mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellEditTracker, type ShellEdit } from "./agent-shell-edits.js";

// Attribution by inode change across a command, against real files: a stat is what the tracker reads.

let root = "";
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "shell-edits-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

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
