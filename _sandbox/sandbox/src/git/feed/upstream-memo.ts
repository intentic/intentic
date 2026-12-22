import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { GitRunner } from "@intentic/base/git";
import { commonDirOf, gitDirOf } from "../../store/git/git-dir.js";
import { refShaFromFiles } from "../../store/git/head-files.js";
import { readOnFeed } from "./checkout-feed.js";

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
const letGo = (held: Map<string, unknown>): void => {
    for (const [oldest] of held) {
        if (held.size <= MAX_KEPT) {
            break;
        }
        held.delete(oldest);
    }
};

const INCLUDES = /^\s*\[include/im;

// What a checkout's own config says, all of it; undefined where git must say: no config, or one that includes another file.
const configOf = async (gitDir: string, commonDir: string): Promise<string | undefined> => {
    const [config, own] = await Promise.all([
        readFile(join(commonDir, "config"), "utf8").catch(undefinedIfMissing),
        // A linked worktree may have a config of its own (extensions.worktreeConfig).
        readFile(join(gitDir, "config.worktree"), "utf8").catch(undefinedIfMissing),
    ]);
    const text = `${config ?? ""}\0${own ?? ""}`;
    return config === undefined || INCLUDES.test(text) ? undefined : text;
};

type Inputs = Pick<Kept, "config" | "shallow" | "branch">;

// What the answer depends on besides the upstream ref, whose name is part of the answer; undefined where git must say.
const inputsOf = async (checkout: string, gitDir: string, commonDir: string, branch: string): Promise<Inputs | undefined> => {
    const [config, shallow, sha] = await Promise.all([
        configOf(gitDir, commonDir),
        stat(join(commonDir, "shallow"), { bigint: true }).catch(undefinedIfMissing),
        refShaFromFiles(checkout, `refs/heads/${branch}`),
    ]);
    if (config === undefined || sha === undefined) {
        return undefined;
    }
    return { config, shallow: shallow === undefined ? "" : `${String(shallow.ino)}:${String(shallow.mtimeNs)}:${String(shallow.size)}`, branch: sha };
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
    letGo(kept);
    return standing;
};

interface KeptRemote {
    readonly config: string;
    readonly at: number;
    readonly remote: string | undefined;
}

const remotes = new Map<string, KeptRemote>();

/** The remote `read` picks from what the checkout has configured, or the one kept from before while its config says the
 *  same: remotes are named nowhere else in a repository. The checkout feed kept it for a minute at most, so a repository
 *  whose branch follows nothing asked git at every scan (2026-12-22: 1,300 a day); it still does where the config includes
 *  another file. A `read` that throws is not kept. */
export const keptRemote = async (checkout: string, git: GitRunner, read: () => Promise<string | undefined>): Promise<string | undefined> => {
    // allow(silent-catch): a file this cannot read is git's to read, which answers or fails as it always did.
    const gitDir = await gitDirOf(checkout).catch(() => undefined);
    const commonDir = gitDir === undefined ? undefined : await commonDirOf(gitDir);
    // allow(silent-catch): as above.
    const configNow = async (): Promise<string | undefined> => (gitDir === undefined || commonDir === undefined ? undefined : configOf(gitDir, commonDir).catch(() => undefined));
    const config = await configNow();
    if (gitDir === undefined || config === undefined) {
        return readOnFeed("configured-remote", checkout, git, read);
    }
    const held = remotes.get(gitDir);
    remotes.delete(gitDir);
    if (held?.config === config && Date.now() - held.at < MAX_AGE_MS) {
        remotes.set(gitDir, held);
        return held.remote;
    }
    const at = Date.now();
    const remote = await read();
    if ((await configNow()) === config) {
        remotes.set(gitDir, { config, at, remote });
        letGo(remotes);
    }
    return remote;
};
