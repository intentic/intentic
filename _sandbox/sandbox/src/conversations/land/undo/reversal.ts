import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import { mainBranchOf } from "../../../git/agent-refs.js";
import { headSha } from "../../../git/changes/changes.js";
import { chunkPaths } from "../../../git/changes/changes-index.js";
import { uncommittedPaths } from "../../../git/changes/checkout-status.js";
import { identity, withPrivateIndex } from "../../../git/git.js";
import { AGENT_GIT_AUTHOR, type CommitSigner } from "../../../git-identity.js";
import { opt } from "../../../opt.js";
import { unwrittenReasons } from "../patch/classify-delta.js";
import { derivedOf, mergeTree, planThreeWay, type ThreeWay, unwrittenThreeWay, writeThreeWay, writtenBy } from "../patch/three-way.js";

// WORK TAKEN BACK OUT OF A MAIN TREE, AND PUT BACK (2026-12-31). Both are the same act: a change that is in the tree
// reversed by content, each commit by a commit of its own (what `git revert` writes, so History strikes it through) and
// work nothing has committed by a merge into the files as they stand. Everything is decided before anything is written:
// the reverting commits are made in the object store (merge-tree), where `git revert` works in the tree and leaves it to
// be cleaned up after a clash, and the branch then only moves forward onto them. So a refusal has touched nothing, and
// names exactly the files it is about. Several repositories go together or not at all: one that will not take its write
// brings the ones before it back.

/** What is reversed in one repo: `open` first, then the commits in the order given. */
export interface Reversal {
    readonly repo: string;
    readonly main: string;
    // Uncommitted work, as the commit the files go from and the one they go to.
    readonly open?: { readonly from: string; readonly to: string };
    readonly commits: readonly { readonly sha: string; readonly subject: string; readonly again?: true }[];
}

export interface Reversed {
    readonly repo: string;
    // The commit made for each one reversed.
    readonly commits: readonly { readonly sha: string; readonly revert: string }[];
    // What the tree went from and to, each as a commit or a tree, for whatever reads the change afterwards.
    readonly wrote: readonly { readonly from: string; readonly tip: string }[];
}

interface Plan extends Reversed {
    readonly main: string;
    readonly open?: ThreeWay;
    // The branch's tip now, and the one it moves to.
    readonly head: string;
    readonly next: string;
}

const listed = (stdout: string): string[] => stdout.split("\0").filter((path) => path !== "");

const pathsBetween = async (dir: string, from: string, to: string, git: GitRunner): Promise<string[]> =>
    from === to ? [] : listed((await git(dir, ["diff", "--name-only", "--no-renames", "-z", from, to])).stdout);

// The merged tree with these paths as `kept` has them: derived files that clashed, which their writers make again.
const withPathsOf = (dir: string, tree: string, kept: string, paths: readonly string[], git: GitRunner): Promise<string> =>
    withPrivateIndex(async (env) => {
        await git(dir, ["read-tree", tree], env);
        for (const chunk of chunkPaths(paths)) {
            await git(dir, ["restore", "--staged", `--source=${kept}`, "--", ...chunk], env);
        }
        return (await git(dir, ["write-tree"], env)).stdout.trim();
    });

// The words git's own revert writes, which is how every reader of history knows one.
const revertMessage = ({ sha, subject, again }: Reversal["commits"][number]): string => `${again === true ? "Reapply" : "Revert"} "${subject}"\n\nThis reverts commit ${sha}.`;

interface Clash {
    readonly paths: LandConflict["paths"];
    readonly clean: number;
}
type Verdict<T> = { readonly clash: Clash } | { readonly plan: T };

const diverged = (paths: readonly string[]): LandConflict["paths"] => paths.map((path) => ({ path, reason: "diverged" as const }));

// Each commit reversed on top of the one before, in the object store alone. A reversal that comes to nothing still
// makes its commit: it is what says the work is out.
const revertsOnto = async (
    { main, commits }: Reversal,
    head: string,
    signer: CommitSigner,
    git: GitRunner,
): Promise<Verdict<{ readonly next: string; readonly made: readonly { sha: string; revert: string }[] }>> => {
    const made: { sha: string; revert: string }[] = [];
    let at = head;
    for (const commit of commits) {
        const merged = await mergeTree(main, commit.sha, at, `${commit.sha}^`, git);
        const derived = merged.conflicted.length === 0 ? new Set<string>() : await derivedOf(main, merged.conflicted, git);
        const clashing = merged.conflicted.filter((path) => !derived.has(path));
        if (clashing.length > 0) {
            const touched = await pathsBetween(main, `${commit.sha}^`, commit.sha, git);
            return { clash: { paths: diverged(clashing), clean: touched.filter((path) => !clashing.includes(path)).length } };
        }
        const tree = derived.size === 0 ? merged.result : await withPathsOf(main, merged.result, at, [...derived], git);
        at = (await git(main, [...identity(signer), "commit-tree", tree, "-p", at, "-m", revertMessage(commit)])).stdout.trim();
        made.push({ sha: commit.sha, revert: at });
    }
    return { plan: { next: at, made } };
};

// The uncommitted half: where the files hold something else on the same lines, nothing of it is written.
const openOut = async ({ repo, main, open }: Reversal, scratch: string, git: GitRunner): Promise<Verdict<ThreeWay | undefined>> => {
    if (open === undefined) {
        return { plan: undefined };
    }
    const planned = await planThreeWay(main, open.from, open.to, scratch, encodeURIComponent(repo), git);
    const clashing = planned.kind === "held" ? planned.paths : planned.merge.conflicted;
    if (planned.kind === "merge" && clashing.length === 0) {
        return { plan: planned.merge };
    }
    const touched = await pathsBetween(main, open.from, open.to, git);
    return {
        clash: {
            paths: await unwrittenReasons(main, clashing.map((path) => ({ path })), git),
            clean: touched.filter((path) => !clashing.includes(path)).length,
        },
    };
};

// What the tree still holds uncommitted once the open half is out.
const dirtyAfter = async (main: string, head: string, open: ThreeWay | undefined, git: GitRunner): Promise<ReadonlySet<string>> => {
    const dirty = await uncommittedPaths(main, git);
    if (open === undefined) {
        return dirty;
    }
    const left = new Set(await pathsBetween(main, head, open.result, git));
    const written = new Set(await writtenBy(main, open, git));
    return new Set([...dirty].filter((path) => left.has(path) || !written.has(path)));
};

const planReversal = async (reversal: Reversal, scratch: string, signer: CommitSigner, git: GitRunner): Promise<Verdict<Plan>> => {
    const { repo, main } = reversal;
    const head = await headSha(main, git);
    if (head === undefined) {
        // the repository is gone, or holds no commit: reported as a land reports one it cannot reach.
        return { clash: { paths: [], clean: 0 } };
    }
    const open = await openOut(reversal, scratch, git);
    if ("clash" in open) {
        return open;
    }
    const reverts = await revertsOnto(reversal, head, signer, git);
    if ("clash" in reverts) {
        return reverts;
    }
    const { next, made } = reverts.plan;
    const touched = await pathsBetween(main, head, next, git);
    const dirty = touched.length === 0 ? new Set<string>() : await dirtyAfter(main, head, open.plan, git);
    const inTheWay = touched.filter((path) => dirty.has(path));
    if (inTheWay.length > 0) {
        return { clash: { paths: inTheWay.map((path) => ({ path, reason: "workspace" as const })), clean: touched.length - inTheWay.length } };
    }
    const wrote = [
        ...(open.plan === undefined ? [] : [{ from: open.plan.ours, tip: open.plan.result }]),
        ...(next === head ? [] : [{ from: head, tip: next }]),
    ];
    return { plan: { repo, main, head, next, commits: made, wrote, ...opt("open", open.plan) } };
};

const conflictOf = async ({ repo, main }: Reversal, { paths, clean }: Clash, git: GitRunner): Promise<LandConflict> => ({
    repo,
    paths: [...paths],
    clean,
    // a checkout that is gone has no branch to name.
    ...opt("mainBranch", await mainBranchOf(main, git).catch(() => undefined)),
});

// What was staged of the files just written is staged no more: it is the content that went. Everything else staged stays.
const unstage = async (main: string, paths: readonly string[], git: GitRunner): Promise<void> => {
    const staged = new Set(listed((await git(main, ["diff", "--cached", "--name-only", "--no-renames", "-z"])).stdout));
    for (const chunk of chunkPaths(paths.filter((path) => staged.has(path)))) {
        await git(main, ["reset", "-q", "--", ...chunk]);
    }
};

const patchPathOf = (scratch: string, repo: string, name: string): string => join(scratch, `${encodeURIComponent(repo)}.${name}.patch`);

// Moves the branch and the files that differ, and nothing else: what is staged or edited elsewhere stays as it is.
const moveBranch = async (main: string, from: string, to: string, git: GitRunner): Promise<void> => {
    if (from === to) {
        return;
    }
    // Exits 1 where a file differs from the index, which is not what is asked: a file just written back must not read as moved.
    await git(main, ["update-index", "-q", "--refresh"]).catch(() => undefined);
    await git(main, ["read-tree", "-m", "-u", from, to]);
    try {
        await git(main, ["update-ref", "-m", "intentic: landed work reversed", "HEAD", to, from]);
    } catch (error) {
        await git(main, ["read-tree", "-m", "-u", to, from]);
        throw error;
    }
};

const backOpen = async ({ repo, main, open }: Plan, scratch: string, git: GitRunner): Promise<void> => {
    if (open !== undefined) {
        await writeThreeWay(main, { ours: open.result, result: open.ours, conflicted: [] }, patchPathOf(scratch, repo, "back"), git);
    }
};

const writePlan = async (plan: Plan, scratch: string, git: GitRunner): Promise<void> => {
    const { repo, main, open } = plan;
    if (open !== undefined) {
        await writeThreeWay(main, open, patchPathOf(scratch, repo, "undo"), git);
        const unwritten = await unwrittenThreeWay(main, open, scratch, `${encodeURIComponent(repo)}.undo`, git);
        if (unwritten.length > 0) {
            throw new Error(`the files did not take the change: ${unwritten.join(", ")}`);
        }
        await unstage(main, await writtenBy(main, open, git), git);
    }
    try {
        await moveBranch(main, plan.head, plan.next, git);
    } catch (error) {
        await backOpen(plan, scratch, git);
        throw error;
    }
};

const takeBack = async (plan: Plan, scratch: string, git: GitRunner): Promise<void> => {
    await moveBranch(plan.main, plan.next, plan.head, git);
    await backOpen(plan, scratch, git);
};

export type ReversalOutcome = { readonly reversed: readonly Reversed[] } | { readonly conflicts: readonly LandConflict[] };

/**
 * Reverses every stage in turn, each planned whole before any of it is written, on the tree the stage before it left. A
 * stage that is refused, or a write that fails, takes back everything written so far. The caller holds the locks of every
 * repo named.
 */
export const reverse = async (stages: readonly (readonly Reversal[])[], signer: CommitSigner, git: GitRunner): Promise<ReversalOutcome> => {
    const scratch = await mkdtemp(join(tmpdir(), "intentic-undo-"));
    const written: Plan[] = [];
    const undoWritten = async (): Promise<void> => {
        for (const plan of written.toReversed()) {
            await takeBack(plan, scratch, git);
        }
    };
    try {
        for (const stage of stages) {
            const verdicts = await Promise.all(stage.map(async (reversal) => ({ reversal, verdict: await planReversal(reversal, scratch, signer, git) })));
            const clashes = verdicts.flatMap(({ reversal, verdict }) => ("clash" in verdict ? [{ reversal, clash: verdict.clash }] : []));
            if (clashes.length > 0) {
                await undoWritten();
                return { conflicts: await Promise.all(clashes.map(({ reversal, clash }) => conflictOf(reversal, clash, git))) };
            }
            for (const { verdict } of verdicts) {
                if ("plan" in verdict) {
                    await writePlan(verdict.plan, scratch, git);
                    written.push(verdict.plan);
                }
            }
        }
        return { reversed: written.map(({ repo, commits, wrote }) => ({ repo, commits, wrote })) };
    } catch (error) {
        await undoWritten();
        throw error;
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

/**
 * The main line's `head` with these paths as `tip` has them: what a land left in the tree of its own, as the commit its
 * uncommitted work is taken out from and put back to. It descends from both, so a ref on it keeps the land too.
 */
export const landedOver = (main: string, head: string, tip: string, paths: readonly string[], message: string, git: GitRunner): Promise<string> =>
    withPrivateIndex(async (env) => {
        await git(main, ["read-tree", head], env);
        for (const chunk of chunkPaths(paths)) {
            await git(main, ["restore", "--staged", `--source=${tip}`, "--", ...chunk], env);
        }
        const tree = (await git(main, ["write-tree"], env)).stdout.trim();
        return (await git(main, [...identity(AGENT_GIT_AUTHOR), "commit-tree", tree, "-p", head, "-p", tip, "-m", message])).stdout.trim();
    });
