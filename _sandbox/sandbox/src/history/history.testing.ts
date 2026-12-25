import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { sh, silentLogger, tempDir } from "../git/git.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { createWorkspaceHistory } from "./history.js";
import type { HistoryGitRunner } from "./history-git.js";

/** A workspace and a history root of its own, snapshotted by the real git unless `git` stands in for it. */
export const historyOf = async (git?: HistoryGitRunner) => {
    const base = await tempDir();
    const work = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(work, { recursive: true });
    await mkdir(join(historyRoot, "gits"), { recursive: true });
    const scope = (name: string): string => join(historyRoot, "scopes", `${encodeURIComponent(name)}.git`);
    return {
        base,
        work,
        historyRoot,
        scope,
        history: createWorkspaceHistory({ workspace: workspacePaths(work), historyRoot, logger: silentLogger }, git),
        // The paths a scope's newest snapshot records.
        recorded: async (name = "root"): Promise<string[]> =>
            (await sh(work, "--git-dir", scope(name), "ls-tree", "-r", "-z", "--name-only", "refs/snapshots/head")).split("\0").filter((path) => path !== ""),
    };
};
