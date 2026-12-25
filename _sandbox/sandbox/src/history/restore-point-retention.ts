import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathExists, writeFileAtomic } from "@intentic/base/fs";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Logger } from "pino";
import type { HistoryGitRunner } from "./history-git.js";
import type { BareRun, Scope } from "./history-scopes.js";

// RESTORE-POINT RETENTION (2026-10-13). Restore points older than settings.retention.restorePointKeepDays are cut off with
// git's own shallow boundary rather than by rewriting the chain. The newest snapshot before the cut stays as the
// chain's root ("the base", listed in <gitDir>/shallow): it is the state every later point that has no commit of its
// own in this scope restores to, so cutting it too would make a newer restore skip the scope. It is hidden from the
// timeline (history.ts reads it as an interval capture), everything behind it becomes unreachable, and a `gc` takes
// that off the disk. Rewriting the kept commits instead would cost one git process per kept snapshot on every run; the
// boundary costs one file. Rejected: grafts or replace refs, which keep the objects. A deleted repo's scope with nothing
// newer than the cut is removed whole: nothing it holds is inside the window.

// Cut scopes under the history lock, then collect outside it so snapshots do not wait on multi-minute repacks.
// RETENTION_GRACE_MS protects not-yet-referenced snapshot objects, including repack/prune children surviving a budget stop; never prune=now.
// First collection loosens still-young objects with their pack times; keep the pending mark until a later collection starts beyond that grace.
export const RETENTION_GRACE_MS = 60 * 60_000;

// How long one sweep's collections may run in all. Outside the lock, a long one costs nobody a wait, so this only
// bounds a git that will never finish; generous, since the store this exists for repacks for minutes. Scopes not
// reached keep their pending mark for the next pass.
const COLLECTION_BUDGET_MS = 2 * 60 * 60_000;

// The pending mark: written by a cut that left objects to collect, holding when the first collection of them ran.
const PENDING_MARK = "retention-gc-pending";

// The bases of a scope, by commit sha: the commits the timeline shows as no checkpoint.
export const retentionBases = async (gitDir: string): Promise<Set<string>> => {
    const text = (await readFile(join(gitDir, "shallow"), "utf8").catch(undefinedIfMissing)) ?? "";
    return new Set(text.split("\n").filter((line) => line !== ""));
};

interface RetentionDeps {
    readonly git: HistoryGitRunner;
    readonly logger: Logger;
    // How to run a tree-only command against a scope's bare git dir.
    readonly bareOf: (scope: Scope) => BareRun;
}

// Cuts a scope's snapshots taken before `before` (epoch ms) off its timeline; returns how many it took off. The objects
// they held go with the collection (`collectScopes`), which a cut that left any marks as pending.
const cutScope = async ({ git, logger, bareOf }: RetentionDeps, scope: Scope, before: number): Promise<number> => {
    const bare = bareOf(scope);
    if (!(await pathExists(join(scope.gitDir, "refs")))) {
        return 0;
    }
    // A scope with no snapshot yet has no head to log, and nothing to prune.
    const head = (await git(["log", "-1", "--format=%ct", "refs/snapshots/head"], bare).catch(() => ({ stdout: "" }))).stdout.trim();
    if (head === "") {
        return 0;
    }
    if (Number(head) * 1000 < before && scope.name !== "root" && !(await pathExists(scope.worktree))) {
        const count = Number((await git(["rev-list", "--count", "refs/snapshots/head"], bare)).stdout.trim());
        await rm(scope.gitDir, { recursive: true, force: true });
        logger.info({ scope: scope.name, snapshots: count }, "history: removed a deleted repo's restore points past retention");
        return count;
    }
    // Never hide the newest snapshot, even when the whole store is old. Ask git for one boundary and a count rather
    // than bringing weeks of minute-by-minute history into the daemon's heap.
    const sha = (
        await git(["log", "-1", "--format=%H", `--before=${String(Math.ceil(before / 1000) - 1)}`, "refs/snapshots/head^"], bare).catch(() => ({
            stdout: "",
        }))
    ).stdout.trim();
    if (sha === "") {
        return 0;
    }
    const behind = Number((await git(["rev-list", "--count", sha], bare)).stdout.trim()) - 1;
    const hidden = (await retentionBases(scope.gitDir)).has(sha);
    if (behind === 0 && hidden) {
        return 0;
    }
    // Marked before the cut, so a crash between the two writes still collects. A new cut starts the count of
    // collections over: what it leaves unreachable has not been through one yet.
    if (behind > 0) {
        await writeFileAtomic(join(scope.gitDir, PENDING_MARK), "pending\n");
    }
    await writeFileAtomic(join(scope.gitDir, "shallow"), `${sha}\n`);
    if (behind > 0) {
        // The reflog would keep what the cut left behind reachable; it goes now, under the lock, with the cut.
        await git(["reflog", "expire", "--expire=now", "--all"], bare);
    }
    return behind + (hidden ? 0 : 1);
};

interface CutOutcome {
    // Snapshots taken off the timeline.
    readonly removed: number;
    // Scopes holding objects a cut left for the collection, this pass's or an earlier one's.
    readonly collect: readonly Scope[];
}

// The quick half, under the history lock: every scope's cut in turn; one that fails is logged and the rest still go.
export const cutScopes = async (deps: RetentionDeps, scopes: readonly Scope[], before: number): Promise<CutOutcome> => {
    let removed = 0;
    const collect: Scope[] = [];
    for (const scope of scopes) {
        try {
            removed += await cutScope(deps, scope, before);
        } catch (error) {
            deps.logger.warn({ err: error, scope: scope.name }, "history: pruning restore points failed");
        }
        // Read after the cut, so an earlier pass's unfinished collection is carried on whatever this pass's cut decided.
        if (await pathExists(join(scope.gitDir, PENDING_MARK))) {
            collect.push(scope);
        }
    }
    return { removed, collect };
};

// When the first collection since a pending mark's cut ran; undefined when none has yet.
const lastCollection = async (mark: string): Promise<number | undefined> => {
    const said = /^gc (\d+)$/u.exec(((await readFile(mark, "utf8").catch(undefinedIfMissing)) ?? "").trim())?.[1];
    return said === undefined ? undefined : Number(said);
};

// The slow half, OUTSIDE the history lock: each pending scope's gc, pruned with the grace, under one budget for all.
export const collectScopes = async (deps: RetentionDeps, scopes: readonly Scope[]): Promise<void> => {
    const signal = AbortSignal.timeout(COLLECTION_BUDGET_MS);
    for (const scope of scopes) {
        if (signal.aborted) {
            deps.logger.warn({ scope: scope.name }, "history: restore-point collection ran out of time; the next pass carries on");
            return;
        }
        const mark = join(scope.gitDir, PENDING_MARK);
        const started = Date.now();
        try {
            // A cruft pack would keep what the cut left unreachable; with it off, `-A` drops what is past the grace.
            await deps.git(["-c", "gc.cruftPacks=false", "gc", `--prune=${String(RETENTION_GRACE_MS / 1000)}.seconds.ago`, "-q"], { ...deps.bareOf(scope), signal });
        } catch (error) {
            deps.logger.warn({ err: error, scope: scope.name }, "history: collecting pruned restore points failed; the next pass tries again");
            continue;
        }
        // Done once a collection has started a grace after the first since the cut (above), which only loosened: every
        // object the cut left is then loose and no newer than that first one.
        const first = await lastCollection(mark);
        if (first !== undefined && started - RETENTION_GRACE_MS >= first) {
            await rm(mark, { force: true });
        } else if (first === undefined && (await pathExists(mark))) {
            await writeFileAtomic(mark, `gc ${String(started)}\n`);
        }
    }
};
