import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import { refShaFromFiles } from "../../store/git/head-files.js";

// WHERE A BRANCH STANDS AGAINST ITS UPSTREAM, KEPT WHILE WHAT IT WAS READ FROM STANDS. Which ref a branch follows is
// written in the repository's config, and how far apart the two are is decided by the two commits and the history between
// them, so an answer holds until the config, either ref or the shallow boundary changes: four small files read, not a
// process. Following the remote asked git twice per repository every two minutes, the Changes list and the backup status
// once per repository per read (2026-12-22: most of 44,000 `for-each-ref` in a day, nearly all with the answer of the
// one before). Anything the files do not say outright (a ref neither loose nor packed, a config that includes another)
// is not kept.

/** A branch's upstream, its remote and how far apart they are; `unborn` is a branch with no commit yet. */
export interface UpstreamStanding {
    readonly upstream?: string;
    readonly remote?: string;
    readonly ahead: number;
    readonly behind: number;
    readonly unborn?: true;
}

/** One reading, with the full name of the upstream ref it counted against; "" for a branch that follows none. */
export interface UpstreamReading {
    readonly ref: string;
    readonly standing: UpstreamStanding;
}

interface Kept {
    readonly config: string;
    readonly shallow: string;
    readonly branch: string;
    readonly ref: string;
    readonly upstream: string | undefined;
    readonly at: number;
    // Absent where only the ref's name was learned: its commit has to be read before git counts against it, too.
    readonly standing?: UpstreamStanding;
}

// The machine's own git config, which also may name a remote, is not read here: how long a change to it can go unseen.
const MAX_AGE_MS = 10 * 60_000;
// Repositories times the branches asked of each; the least recently asked goes first.
const MAX_KEPT = 256;
const kept = new Map<string, Kept>();

const INCLUDES = /^\s*\[include/im;

type Inputs = Pick<Kept, "config" | "shallow" | "branch">;

// What the answer depends on besides the upstream ref, whose name is part of the answer; undefined where git must say.
const inputsOf = async (checkout: string, gitDir: string, commonDir: string, branch: string): Promise<Inputs | undefined> => {
    const [config, own, shallow, sha] = await Promise.all([
        readFile(join(commonDir, "config"), "utf8").catch(undefinedIfMissing),
        // A linked worktree may have a config of its own (extensions.worktreeConfig).
        readFile(join(gitDir, "config.worktree"), "utf8").catch(undefinedIfMissing),
        stat(join(commonDir, "shallow"), { bigint: true }).catch(undefinedIfMissing),
        refShaFromFiles(checkout, `refs/heads/${branch}`),
    ]);
    const text = `${config ?? ""}\0${own ?? ""}`;
    if (config === undefined || sha === undefined || INCLUDES.test(text)) {
        return undefined;
    }
    return { config: text, shallow: shallow === undefined ? "" : `${String(shallow.ino)}:${String(shallow.mtimeNs)}:${String(shallow.size)}`, branch: sha };
};

const sameInputs = (one: Inputs, other: Inputs): boolean => one.config === other.config && one.shallow === other.shallow && one.branch === other.branch;

/** `read`'s answer for `branch` of the checkout, or the one kept from before while nothing it was read from changed. */
export const keptUpstream = async (checkout: string, branch: string, read: () => Promise<UpstreamReading>): Promise<UpstreamStanding> => {
    // allow(silent-catch): a file this cannot read is git's to read, which answers or fails as it always did.
    const gitDir = await gitDirOf(checkout).catch(() => undefined);
    if (gitDir === undefined) {
        return (await read()).standing;
    }
    const commonDir = await commonDirOf(gitDir);
    const look = async (ref: string | undefined): Promise<{ readonly inputs: Inputs | undefined; readonly upstream: string | undefined }> => {
        const [inputs, upstream] = await Promise.all([
            // allow(silent-catch): as above.
            inputsOf(checkout, gitDir, commonDir, branch).catch(() => undefined),
            // allow(silent-catch): as above.
            ref === undefined || ref === "" ? undefined : refShaFromFiles(checkout, ref).catch(() => undefined),
        ]);
        return { inputs, upstream };
    };
    const key = `${gitDir}\0${branch}`;
    const held = kept.get(key);
    const before = await look(held?.ref);
    if (before.inputs !== undefined && held?.standing !== undefined && sameInputs(held, before.inputs) && held.upstream === before.upstream && Date.now() - held.at < MAX_AGE_MS) {
        kept.delete(key);
        kept.set(key, held);
        return held.standing;
    }
    kept.delete(key);
    const at = Date.now();
    const { ref, standing } = await read();
    const after = await look(ref);
    if (after.inputs === undefined || (ref !== "" && after.upstream === undefined)) {
        return standing;
    }
    // The count is kept only where every input stood still around the read: git may otherwise have counted against a commit
    // these files no longer name, and the same commits can come back.
    const still = before.inputs !== undefined && sameInputs(before.inputs, after.inputs) && (ref === "" || (ref === held?.ref && before.upstream === after.upstream));
    kept.set(key, { ...after.inputs, ref, upstream: after.upstream, at, ...(still ? { standing } : {}) });
    for (const [oldest] of kept) {
        if (kept.size <= MAX_KEPT) {
            break;
        }
        kept.delete(oldest);
    }
    return standing;
};
