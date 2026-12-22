import { stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { storeRefFromFiles } from "../store/git/head-files.js";
import type { HistoryGitRunner } from "./history-git.js";
import type { Scope } from "./history-scopes.js";
import type { BareRun } from "./restore-point-retention.js";

// Each scope's newest snapshot, as its next one asks after it: the commit to follow, the tree to differ from, and whether
// the snapshot index still stands as that snapshot left it. 3,000 checkouts were swept in a day for 97 snapshots taken,
// six git processes each (2026-12-22): one that finds nothing to stage has no use for the other five.

const SNAPSHOT_HEAD = "refs/snapshots/head";

// Every worktree-touching command of a scope runs on this index, never on the repository's own.
export const snapshotIndex = (scope: Scope): string => join(scope.gitDir, "snapshot.index");

interface Recorded {
    readonly commit: string;
    readonly tree: string;
    // The snapshot index as it stood once written out as `tree`; undefined for one that was not there to look at.
    readonly index: string | undefined;
}

export interface ScopeHeads {
    // The newest snapshot, undefined for a scope with none.
    readonly head: (scope: Scope) => Promise<string | undefined>;
    readonly treeOf: (scope: Scope, commit: string) => Promise<string | undefined>;
    // Says that `commit`, the newest snapshot, holds `tree`, which the index was just written out as.
    readonly record: (scope: Scope, commit: string, tree: string) => Promise<void>;
    // Whether the index still holds exactly what the newest snapshot does, so nothing to stage is nothing to snapshot.
    readonly standing: (scope: Scope) => Promise<boolean>;
}

const indexState = async (scope: Scope): Promise<string | undefined> => {
    const at = await stat(snapshotIndex(scope), { bigint: true }).catch(undefinedIfMissing);
    return at === undefined ? undefined : `${at.ino}:${at.size}:${at.mtimeNs}`;
};

export const createScopeHeads = (git: HistoryGitRunner, bare: (scope: Scope) => BareRun): ScopeHeads => {
    // One entry a scope, as many as the workspace ever had repos.
    const recorded = new Map<string, Recorded>();

    const revParse = async (scope: Scope, rev: string): Promise<string | undefined> => {
        try {
            return (await git(["rev-parse", "-q", "--verify", rev], bare(scope))).stdout.trim();
        } catch (error) {
            // Exit 1 is `-q --verify` saying the name resolves to nothing; a git that failed to run is no such answer, and
            // reading it as "no previous snapshot" would commit a parentless head over the whole timeline.
            if ((error as { code?: unknown }).code === 1) {
                return undefined;
            }
            throw error;
        }
    };

    // The ref's file first; an absence is git's to say.
    const head = async (scope: Scope): Promise<string | undefined> =>
        (await storeRefFromFiles(scope.gitDir, SNAPSHOT_HEAD)) ?? (await revParse(scope, SNAPSHOT_HEAD));

    return {
        head,
        treeOf: async (scope, commit) => {
            const held = recorded.get(scope.name);
            return held?.commit === commit ? held.tree : await revParse(scope, `${commit}^{tree}`);
        },
        record: async (scope, commit, tree) => void recorded.set(scope.name, { commit, tree, index: await indexState(scope) }),
        standing: async (scope) => {
            const held = recorded.get(scope.name);
            return held?.index !== undefined && held.index === (await indexState(scope)) && held.commit === (await head(scope));
        },
    };
};
