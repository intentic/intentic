import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { defaultGit } from "@intentic/base/git";
import type { ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import { withOwnEditsTrailer } from "../../../git-identity.js";
import { scratchOf, scratchScopeOf } from "../../../git/changes/scratch.js";
import { type EditedPath, ownEditsSubject } from "../../../git/ops/own-edits-subject.js";

// What is uncommitted in one of the main tree's repos, file by file, as the saves that commit work nobody landed read it
// (quiet-save.ts, main-turn-version.ts, ../version-landed.ts): every changed, deleted and untracked file, untracked folders listed file by file.

// How many dirty files are signed closely enough to see a second edit to a file already dirty; past it a file is told
// apart only by being dirty at all.
const SIGNED_FILES_MAX = 2_000;

// One entry of `status --porcelain=v1`: its two-letter code (`??` untracked, ` M`, `D `, ...) and its path.
export interface DirtyFile {
    readonly path: string;
    readonly code: string;
}

// `--no-renames`, so a move reads as the deletion and the addition a commit of both paths records; `-uall`, so a new
// folder reads file by file. A path ending in `/` is a nested checkout git will not look into.
export const dirtyFiles = async (dir: string): Promise<DirtyFile[]> => {
    const { stdout } = await defaultGit(dir, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall", "--no-renames"]);
    return stdout
        .split("\0")
        .filter((entry) => entry.length > 3)
        .map((entry) => ({ code: entry.slice(0, 2), path: entry.slice(3) }));
};

const editedPathOf = (file: DirtyFile): EditedPath => {
    if (file.code.includes("D")) {
        return { path: file.path, change: "deleted" };
    }
    return { path: file.path, change: file.code === "??" || file.code.startsWith("A") ? "added" : "edited" };
};

// What a whole-repo save leaves out (git/changes/scratch.ts), and a nested checkout, which would go in as a gitlink.
export const committableDirt = (files: readonly DirtyFile[], scratch: readonly ScratchPath[], leave: readonly string[] = []): DirtyFile[] => {
    const scratchDirs = scratch.map((entry) => entry.path.replace(/\/$/, ""));
    const left = new Set(leave);
    return files.filter(
        (file) => !file.path.endsWith("/") && !left.has(file.path) && !scratchDirs.some((dir) => file.path === dir || file.path.startsWith(`${dir}/`)),
    );
};

// The message the owner's own edits in a repo are committed under, read off what is about to be committed: its dirty
// files but scratch and the paths left for a land's commit.
export const ownEditsMessage = async (repo: string, dir: string, workspaceRoot: string, leave: readonly string[]): Promise<string> => {
    const scratch = await scratchOf(dir, await scratchScopeOf(repo, workspaceRoot, dir));
    return withOwnEditsTrailer(ownEditsSubject(committableDirt(await dirtyFiles(dir), scratch, leave).map(editedPathOf)));
};

// Each dirty file with what it is now: its code, size and modification time, so a file edited again while already dirty
// reads as changed.
export const signDirt = async (dir: string, files: readonly DirtyFile[]): Promise<ReadonlyMap<string, string>> => {
    const signed = await Promise.all(
        files.map(async (file, index) => {
            if (index >= SIGNED_FILES_MAX) {
                return [file.path, file.code] as const;
            }
            const stat = await lstat(join(dir, file.path)).catch(undefinedIfMissing);
            return [file.path, stat === undefined ? `${file.code}:gone` : `${file.code}:${String(stat.size)}:${String(stat.mtimeMs)}`] as const;
        }),
    );
    return new Map(signed);
};

export const signedDirt = async (dir: string): Promise<ReadonlyMap<string, string>> => signDirt(dir, await dirtyFiles(dir));
