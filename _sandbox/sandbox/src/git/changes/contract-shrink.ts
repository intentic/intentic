import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { lockShrinkage } from "@intentic/constants/contract-shrink";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { materializedPaths } from "./changes-porcelain.js";

// Detects a wire-contract shrink when the landing commit message is drafted (conversations/landed-subject.ts) and forces the
// `!`/Breaking-Note onto it, using the same comparison (@intentic/constants/contract-shrink) as CI's check
// (_tools/checks/contract-shrink.mjs).
// Any file with this basename is a wire-contract lock: JSON whose top-level keys are exported schema names.
const CONTRACT_LOCK_NAME = `contract.lock.json`;

// What committing `paths` would remove from the wire contract vs HEAD (not any merge-base), for each claimed path that
// is a lock; never throws, since a draft must not fail a land.
export const claimedContractShrink = async (dir: string, paths: readonly string[], git: GitRunner = defaultGit): Promise<string[]> => {
    const removed: string[] = [];
    for (const path of paths.filter((candidate) => basename(candidate) === CONTRACT_LOCK_NAME)) {
        const base = await git(dir, [`show`, `HEAD:${path}`])
            .then((result) => result.stdout)
            .catch(() => undefined);
        const head = base === undefined ? undefined : await readFile(join(dir, path), `utf8`).catch(() => undefined);
        if (base !== undefined && head !== undefined) {
            removed.push(...lockShrinkage(base, head));
        }
    }
    return removed;
};

// What a branch takes off the wire contract between two of its commits, each lock read at both; never throws, as above.
export const contractShrinkBetween = async (dir: string, from: string, tip: string, git: GitRunner = defaultGit): Promise<string[]> => {
    const at = (rev: string, path: string): Promise<string | undefined> =>
        git(dir, [`show`, `${rev}:${path}`])
            .then((result) => result.stdout)
            // allow(silent-catch): a lock one side does not have is one added or removed whole, which shrinks nothing listed in it.
            .catch(() => undefined);
    const changed = await git(dir, [`diff`, `--name-only`, `--no-renames`, `-z`, from, tip])
        .then((result) => materializedPaths(result.stdout))
        // allow(silent-catch): a span git cannot list is described without a shrink, as an unreadable lock is.
        .catch((): string[] => []);
    const removed = await Promise.all(
        changed
            .filter((path) => basename(path) === CONTRACT_LOCK_NAME)
            .map(async (path) => {
                const [base, head] = await Promise.all([at(from, path), at(tip, path)]);
                return base === undefined || head === undefined ? [] : lockShrinkage(base, head);
            }),
    );
    return removed.flat();
};
