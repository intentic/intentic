import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { branchSha, mainBranchOf } from "../../../git/agent-refs.js";
import { headSha } from "../../../git/changes/changes.js";
import { opt } from "../../../opt.js";
import type { IsolatedAgent, RepoRecord } from "../../registry/agents-store.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { anchorOf } from "../agent-changes.js";
import { type BranchLines, lineDirOf, NO_BRANCH_LINES } from "../branch/branch-land.js";
import { applies, refusal } from "./apply-refusal.js";
import { classifyDelta, refusalInto } from "./classify-delta.js";
import { writePatch } from "./land-patch.js";
import { UNDERIVED } from "../rederive.js";
import { landsClean, wholeAnchorOf } from "./whole-branch.js";

// One repo's share of outstandingConflicts, under its lock: what a land would refuse there today, read-only.
const repoOutstandingConflict = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    { repo, base, landedTip }: RepoRecord,
    main: string,
    mainLine: string,
    patchDir: string,
    git: GitRunner,
): Promise<LandConflict | undefined> => {
    if (!(await pathExists(join(main, ".git")))) {
        // Vanished main checkout: reported the same way land itself reports it.
        return { repo, paths: [], clean: 0 };
    }
    const attached = await worktrees.attached(entry.id, repo);
    const worktree = worktrees.worktreeDir(entry.id, repo);
    const tip = attached ? await headSha(worktree, git) : await branchSha(main, entry.placement.branch, git);
    if (tip === undefined) {
        return undefined;
    }
    const refDir = attached ? worktree : main;
    const from = await anchorOf(entry.placement, refDir, mainLine, tip, landedTip, base, git);
    if (tip === from) {
        return undefined;
    }
    const patchPath = join(patchDir, `${encodeURIComponent(repo)}.patch`);
    if ((await writePatch(main, patchPath, [from, tip, ...UNDERIVED], git)) === 0) {
        return undefined;
    }
    // Applies whole or already whole: nothing refuses today, whatever refused before.
    const refused = await refusal(main, patchPath, "forward", git);
    if (refused === undefined || (await applies(main, patchPath, "reverse", git))) {
        return undefined;
    }
    const report = await classifyDelta(main, from, tip, patchDir, repo, refused, git);
    if (report.blocked.length === 0) {
        return undefined;
    }
    // What the land itself falls back to (whole-branch.ts): a whole branch that goes in is no conflict.
    const whole = await wholeAnchorOf(entry.placement, refDir, mainLine, tip, from, landedTip, base, git);
    if (whole !== undefined && (await landsClean(main, whole, tip, patchDir, repo, git))) {
        return undefined;
    }
    const mainBranch = await mainBranchOf(main, git);
    return { repo, paths: report.blocked, clean: report.clean.length, ...opt("mainBranch", mainBranch) };
};

// Re-derives the stored conflict report live against today's tree, read-only: the stored report rots once the user
// commits or the main line moves past it. The stored event itself (what keeps the card on `conflict`) is untouched.
export const outstandingConflicts = async (
    worktrees: AgentWorktrees,
    entry: IsolatedAgent,
    // The parent whose checkout the work goes into, as the land itself would write it; undefined for the main tree.
    into: string | undefined = undefined,
    lines: BranchLines = NO_BRANCH_LINES,
    git: GitRunner = defaultGit,
): Promise<LandConflict[]> => {
    const conflicts: LandConflict[] = [];
    const patchDir = await mkdtemp(join(tmpdir(), "intentic-classify-"));
    try {
        for (const composed of entry.placement.repos) {
            const { repo } = composed;
            const mainLine = lineDirOf(worktrees, lines, repo);
            const main = into === undefined ? mainLine : worktrees.worktreeDir(into, repo);
            const conflict = await worktrees.withRepoLock(repo, () => repoOutstandingConflict(worktrees, entry, composed, main, mainLine, patchDir, git));
            if (conflict !== undefined) {
                conflicts.push(conflict);
            }
        }
    } finally {
        await rm(patchDir, { recursive: true, force: true });
    }
    return refusalInto(conflicts, into);
};
