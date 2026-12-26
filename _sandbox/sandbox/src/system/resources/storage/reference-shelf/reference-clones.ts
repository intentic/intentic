import { mkdir, readdir, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { type GitRunner, politeGit } from "@intentic/base/git";
import type { StorageCleanResult } from "@intentic/sandbox-contract/schemas/metrics";
import type { Logger } from "pino";
import { type Chore, DAY_MS } from "../../../chore-clock.js";
import type { PressureRelief } from "../disk-pressure.js";
import { readRunningPrograms, type RunningProgram } from "../running-programs.js";
import type { StorageRoots } from "../storage-catalog.js";
import { cleanCategory, type CloneCompaction } from "../storage-clean.js";

/* THE REFERENCE SHELF, KEPT TO WHAT IS READ (2026-12-13). Agents clone outside codebases into `/work/refs` to study
   them, and the skill asks for `git clone --filter=blob:none`; on the intentic sandbox every one of its 50 clones was a
   full clone anyway, 45 GB with 37 GB of it git history (19 GB for one repository), counted on the Storage card as the
   owner's own work.

   A full clone is turned into what that flag would have made, in place and without the network: git rewrites the clone's
   objects into one pack without the file contents of past commits (`repack --filter=blob:none`; the current files'
   contents stay, so status and diff work offline), marks it as fetched from the clone's remote, and from then on fetches
   a missing file content from that remote the moment something reads it, as a blobless clone does. Every commit and
   tree stays. Measured on a throwaway clone: history-only contents dropped, a `git show` of one fetched it back,
   `git status`, `fsck` and `gc` clean after.

   Nothing that remote may lack is ever dropped: a clone is left whole when it is shallow, has no remote or several
   without an `origin`, has a commit that no remote-tracking branch or tag reaches (an unpushed commit, a stash), has
   staged changes, or when the disk lacks room for git to rewrite its object store. Tags count as the remote's: a clone
   gets them from it. A clone made or changed in the last day, or one a running program names, is the plan's to keep
   (../storage-catalog.ts). Daily, and on the Storage card's clean, and when the disk is short. */

type CompactOutcome = "compacted" | "whole" | "failed";

// Git's rewrite holds the old store and the new two at once: room for all of it, and a margin the disk keeps after.
const ROOM_MARGIN_BYTES = 2 * 2 ** 30;

// Where the rewrite puts what it drops, inside the clone's git dir so it is on the same disk; removed once it is done,
// and before a rewrite starts, should a killed one have left it.
const DROPPED_DIR = "intentic-compact";

// One rewrite per clone at a time: the daily chore, a clean and a relief may all reach the same one.
const compacting = new Set<string>();

const lines = (text: string): string[] =>
    text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");

// Why a clone stays whole, or undefined when its remote holds everything it would drop.
const keptBecause = async (dir: string, git: GitRunner): Promise<string | undefined> => {
    const out = async (args: readonly string[]): Promise<string> => (await git(dir, args)).stdout.trim();
    // A folder inside some other repository (the workspace's own) is not a clone of its own.
    if ((await out(["rev-parse", "--absolute-git-dir"])) !== join(dir, ".git")) {
        return "not a clone";
    }
    if ((await out(["rev-parse", "--is-shallow-repository"])) === "true") {
        return "shallow";
    }
    const remote = remoteOf(lines(await out(["remote"])));
    if (remote === undefined) {
        return "no single remote";
    }
    if ((await out(["for-each-ref", "--count=1", `refs/remotes/${remote}/`])) === "") {
        return "no remote-tracking branches";
    }
    if ((await out(["rev-list", "--all", "--not", `--remotes=${remote}`, "--tags", "-n", "1"])) !== "") {
        return "commits its remote may lack";
    }
    if ((await out(["diff", "--cached", "--name-only"])) !== "") {
        return "staged changes";
    }
    return undefined;
};

const remoteOf = (remotes: readonly string[]): string | undefined => (remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : undefined);

// Every pack in the clone's store, and whether each is marked as fetched from a promisor remote.
const packsOf = async (gitDir: string): Promise<{ readonly packs: readonly string[]; readonly marked: ReadonlySet<string> }> => {
    // A clone with no pack yet, or a `.git` that is a link file into another repository's store, lists none.
    const names = (await readdir(join(gitDir, "objects", "pack")).catch(undefinedIfMissing)) ?? [];
    const packs = names.filter((name) => name.endsWith(".pack")).map((name) => name.slice(0, -".pack".length));
    return { packs, marked: new Set(names.filter((name) => name.endsWith(".promisor")).map((name) => name.slice(0, -".promisor".length))) };
};

// Whether the disk holds a second copy of the clone's objects while git rewrites them.
const roomFor = async (dir: string, git: GitRunner): Promise<boolean> => {
    const counted = Object.fromEntries(
        lines((await git(dir, ["count-objects", "-v"])).stdout).map((line) => {
            const [key = "", value = "0"] = line.split(":");
            return [key.trim(), Number(value.trim())];
        }),
    );
    // count-objects reports KiB.
    const storeBytes = ((counted["size-pack"] ?? 0) + (counted["size"] ?? 0)) * 1024;
    const disk = await statfs(dir);
    return disk.bavail * disk.bsize > storeBytes + ROOM_MARGIN_BYTES;
};

// Whether a clone holds a pack git could thin. A store of loose objects alone is small; one whose every pack came from a
// promisor is compact already.
const compactable = async (dir: string): Promise<boolean> => {
    const { packs, marked } = await packsOf(join(dir, ".git"));
    return packs.some((pack) => !marked.has(pack));
};

const compactNow = async (dir: string, git: GitRunner, logger: Pick<Logger, "info">): Promise<CompactOutcome> => {
    const gitDir = join(dir, ".git");
    if (!(await compactable(dir))) {
        return "whole";
    }
    const reason = (await keptBecause(dir, git)) ?? ((await roomFor(dir, git)) ? undefined : "no room to rewrite it");
    if (reason !== undefined) {
        logger.info({ dir, reason }, "storage: left a reference clone whole");
        return "whole";
    }
    const remote = remoteOf(lines((await git(dir, ["remote"])).stdout)) ?? "origin";
    // Marked as a partial clone first: one killed before the rewrite ends holds every object still, and is retried.
    for (const [key, value] of [
        [`remote.${remote}.promisor`, "true"],
        [`remote.${remote}.partialclonefilter`, "blob:none"],
        ["core.repositoryformatversion", "1"],
        ["extensions.partialclone", remote],
    ] as const) {
        await git(dir, ["config", key, value]);
    }
    const dropped = join(gitDir, DROPPED_DIR);
    await rm(dropped, { recursive: true, force: true });
    // git writes the dropped pack into this folder but does not make it.
    await mkdir(dropped);
    try {
        await git(dir, ["-c", "repack.writeBitmaps=false", "repack", "-a", "-d", "-q", "--filter=blob:none", `--filter-to=${join(dropped, "pack")}`]);
        // What is left came from the remote, as a blobless clone's one pack did: marked so, git fetches what it lacks.
        const after = await packsOf(gitDir);
        await Promise.all(after.packs.filter((pack) => !after.marked.has(pack)).map((pack) => writeFile(join(gitDir, "objects", "pack", `${pack}.promisor`), "")));
    } finally {
        await rm(dropped, { recursive: true, force: true });
    }
    return "compacted";
};

interface CompactionDeps {
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly git?: GitRunner;
}

// Turns one full clone into a blobless one in place, or says why it stayed whole; a git failure is `failed`, logged.
const compactClone = async (dir: string, deps: CompactionDeps): Promise<CompactOutcome> => {
    if (compacting.has(dir)) {
        return "whole";
    }
    compacting.add(dir);
    try {
        return await compactNow(dir, deps.git ?? politeGit, deps.logger);
    } catch (error) {
        deps.logger.warn({ err: error, dir }, "storage: could not compact a reference clone");
        return "failed";
    } finally {
        compacting.delete(dir);
    }
};

// What a clean of the shelf does with each clone on it (storage-clean.ts CleanDeps). A pack folder that cannot be listed
// is due, so the clone is measured and `run` says what is wrong with it.
export const cloneCompaction = (deps: CompactionDeps): CloneCompaction => ({
    due: (dir) => compactable(dir).catch(() => true),
    run: (dir) => compactClone(dir, deps),
});

interface ReferenceClonesDeps extends CompactionDeps {
    // The volumes as the Storage scan resolves them (disk-storage.ts resolveStorageRoots), read at each run.
    readonly roots: () => Promise<StorageRoots>;
    readonly programs?: () => Promise<readonly RunningProgram[]>;
    readonly now?: () => number;
}

// One pass over the shelf, as the Storage card's clean of the category runs it.
export const compactReferenceClones = async (deps: ReferenceClonesDeps): Promise<StorageCleanResult> => {
    const result = await cleanCategory("references", {
        roots: await deps.roots(),
        now: deps.now ?? Date.now,
        programs: deps.programs ?? readRunningPrograms,
        prune: async () => false,
        compact: cloneCompaction(deps),
    });
    if (result.removed > 0 || result.failed > 0) {
        deps.logger.info({ storage: result }, `storage: compacted reference clones, ${String(Math.round(result.freedBytes / 1e6))} MB freed`);
    }
    return result;
};

export const referenceClonesChore = (deps: ReferenceClonesDeps): Chore => ({
    name: "reference-clones",
    everyMs: DAY_MS,
    run: async () => void (await compactReferenceClones(deps)),
});

// The same pass when the disk is short; it frees nothing anyone needs back, so it goes before any leftover is deleted.
export const referenceClonesRelief = (deps: ReferenceClonesDeps): PressureRelief => ({
    name: "reference clones' history",
    free: async () => (await compactReferenceClones(deps)).removed,
});
