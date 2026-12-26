import { execFileSync } from "node:child_process";
import { mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { mainIncrementalRelief } from "../../../conversations/worktrees/build-outputs/main-incremental.js";
import { statePath } from "../../../state-paths.js";
import { createDiskPressureWatch } from "./disk-pressure.js";
import { leftoversRelief, LEFTOVERS_KEEP_MS } from "./pressure-reliefs.js";
import { referenceClonesRelief } from "./reference-shelf/reference-clones.js";
import type { StorageRoots } from "./storage-catalog.js";
import { plant, removeStorageTrees, storageTree } from "./storage.testing.js";

// The watch with the reliefs it really runs, over throwaway folders: only the disk's free space and the clock are the test's.

afterEach(removeStorageTrees);

const TOTAL = 1000;
const MINUTE = 60_000;
const silent = { info: () => undefined, warn: () => undefined };

const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" });

// A workspace with a clone git already thinned on its shelf, one crate that is not built, and one artifact of today.
const quietWorkspace = async (): Promise<StorageRoots> => {
    const { roots } = await storageTree();
    git(roots.workspace, "init", "-q");
    await writeFile(join(roots.workspace, ".gitignore"), "target/\nrefs/\n");
    await plant(join(roots.workspace, "crate/Cargo.toml"), 1, Date.now());
    const clone = join(roots.workspace, "refs/studied");
    await mkdir(clone, { recursive: true });
    git(clone, "init", "-q");
    await plant(join(clone, "README.md"), 100, Date.now(), LEFTOVERS_KEEP_MS);
    git(clone, "add", ".");
    git(clone, "commit", "-qm", "one");
    git(clone, "repack", "-adq");
    for (const name of await readdir(join(clone, ".git/objects/pack"))) {
        if (name.endsWith(".pack")) {
            await writeFile(join(clone, ".git/objects/pack", name.replace(/pack$/, "promisor")), "");
        }
    }
    await plant(statePath(roots.workspace, ".intentic/records/artifacts/", "today/shot.png"), 10, Date.now());
    return roots;
};

const watchOver = (roots: StorageRoots, named: () => Promise<ReadonlySet<string>> = async () => new Set()) => {
    const disk = { free: 120, now: Date.now() };
    const warned: unknown[] = [];
    // Each relief's own reading of the running programs: one per search it makes.
    const searched: string[] = [];
    const programs = (who: string) => async () => {
        searched.push(who);
        return [];
    };
    const at = async (): Promise<StorageRoots> => roots;
    const watch = createDiskPressureWatch({
        read: async () => ({ freeBytes: disk.free, totalBytes: TOTAL }),
        reap: async () => 0,
        reliefs: [
            mainIncrementalRelief({ workspaceRoot: roots.workspace, historyRoot: roots.history, programs: programs("incremental") }),
            referenceClonesRelief({ roots: at, logger: silent, programs: programs("clones") }),
            leftoversRelief({ roots: at, historyRoot: roots.history, named, programs: programs("leftovers"), now: () => disk.now }),
        ],
        lastScan: async () => undefined,
        tell: async () => undefined,
        changed: () => undefined,
        logger: { info: () => undefined, warn: (fields: unknown) => void warned.push(fields) },
        now: () => disk.now,
    });
    // One look a minute later with this much free; who searched its tree for it.
    const look = async (free: number): Promise<string[]> => {
        searched.length = 0;
        disk.free = free;
        disk.now += MINUTE;
        await watch.tick();
        return [...new Set(searched)];
    };
    return { look, warned };
};

const oldArtifact = async (roots: StorageRoots, name: string): Promise<string> => {
    const file = await plant(statePath(roots.workspace, ".intentic/records/artifacts/", `${name}/shot.png`), 10, Date.now(), LEFTOVERS_KEEP_MS * 2);
    const at = (Date.now() - LEFTOVERS_KEEP_MS * 2) / 1000;
    await utimes(join(file, ".."), at, at);
    return file;
};

test("with nothing to free, a disk that stays short is searched once, not every minute", async () => {
    const roots = await quietWorkspace();
    const { look, warned } = watchOver(roots);
    expect(await look(120)).toEqual(["incremental", "clones", "leftovers"]);
    for (let minute = 0; minute < 5; minute += 1) {
        expect(await look(120)).toEqual([]);
    }
    expect(warned).toEqual([]);
    expect(await pathExists(statePath(roots.workspace, ".intentic/records/artifacts/", "today/shot.png"))).toBe(true);
    expect(await readdir(join(roots.workspace, "refs/studied"))).toContain("README.md");
});

test("free space falling fast after an empty pass is answered at the next look, with what there is to take by then", async () => {
    const roots = await quietWorkspace();
    const { look } = watchOver(roots);
    await look(120);
    await plant(join(roots.workspace, "crate/target/debug/incremental/app-1/dep-graph.bin"), 10, Date.now());
    const old = await oldArtifact(roots, "capture-old");
    expect(await look(120)).toEqual([]);
    expect(await look(110)).toEqual(["incremental", "clones", "leftovers"]);
    expect(await pathExists(join(roots.workspace, "crate/target/debug/incremental"))).toBe(false);
    expect(await pathExists(old)).toBe(false);
    // What gave something is asked again the next minute; the clones, still with nothing, are not.
    expect(await look(110)).toEqual(["incremental", "leftovers"]);
});

test("leftovers that cannot be judged stay, and the reliefs before them still give what they have", async () => {
    const roots = await quietWorkspace();
    const old = await oldArtifact(roots, "capture-old");
    await plant(join(roots.workspace, "crate/target/debug/incremental/app-1/dep-graph.bin"), 10, Date.now());
    let readable = false;
    const { look, warned } = watchOver(roots, async () => {
        if (!readable) {
            throw new Error("the records could not be read");
        }
        return new Set();
    });
    await look(120);
    expect(await pathExists(join(roots.workspace, "crate/target/debug/incremental"))).toBe(false);
    expect(await pathExists(old)).toBe(true);
    expect(warned).toEqual([{ err: new Error("the records could not be read"), relief: "week-old browser captures and artifacts" }]);
    readable = true;
    expect(await look(113)).toContain("leftovers");
    expect(await pathExists(old)).toBe(false);
});
