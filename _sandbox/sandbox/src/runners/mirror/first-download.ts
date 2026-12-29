import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { clamp } from "@intentic/base/format";
import type { RunnerIdentity } from "../runner-identity.js";
import { git, type GitOptions } from "./mirror-git.js";

/* A RUNNER'S FIRST DOWNLOAD LEAVES OUT BIG OLD FILES, AND BRINGS THEM AFTER (2026-12-28). A new runner fetched every
   repository whole before its first turn: 1.5 GB and sixteen minutes for this workspace, 1.2 GB of it earlier versions of
   videos and screenshots no checkout holds. The first fetch now asks for no file over BIG_FILE, then for the big ones
   the lines it is about to check out do hold: 430 MB. The rest come in the background while turns run.

   A size, not every file (`blob:none`): nearly the whole history of the code is here from the first turn, so `git log -p`
   and `git blame` work on it. Until the rest is in, only an old version of a big file is missing, and git says so when it
   is asked for one: an agent's own git holds no key to the parent's door.

   Git keeps the state itself: the first fetch marks the parent as the place the missing files come from (a promisor
   remote), and the repository is made an ordinary one once none is missing. */

const BIG_FILE = "256k";
export const WITHOUT_BIG_FILES = `--filter=blob:limit=${BIG_FILE}`;

// How many objects one fetch names at most: they ride on its command line.
const NAMED_AT_ONCE = 4_000;

/* THE REST COMES BY PATH, THE MOST REVISED FIRST. Git stores the versions of one file as their differences from one
   another, and sends them so when it is asked for them together; asked for one without the version it differs from, the
   parent builds it whole and packs it anew. In the order git lists what is missing, a batch of 400 cost it 17 s of three
   cores and twice the bytes, for a list that was mostly 8,000 versions of nine translation and lock files; by path those
   are 26 MB in 10 s. A batch is then sized by how long the last took, and spans few enough paths that a run of those
   does not end in one with every screenshot in it. */
const PATHS_AT_ONCE = 16;
const FIRST_BATCH = 8;
// About how long a batch is to take: what one cut short loses, and what a turn's own pull may find on the link.
const BATCH_MS = 15_000;
// How many commits' changes are read at once for the paths: git's answer is held whole.
const COMMITS_AT_ONCE = 2_000;

/** Whether this repository still lacks files its first download left out. */
export const lacksBigFiles = async (gitDir: string): Promise<boolean> =>
    // a config that cannot be read names no such place, as in a repository of any other kind.
    /^\s*promisor\s*=\s*true\s*$/m.test(await readFile(join(gitDir, "config"), "utf8").catch(() => ""));

// What `revs` reach and is not here. Quiet: git lists what is missing all the same, not the hundred thousands that are here.
const missingFrom = async (identity: RunnerIdentity, gitDir: string, revs: readonly string[]): Promise<string[]> =>
    (await git(identity, gitDir, ["rev-list", "--quiet", "--objects", "--missing=print", ...revs]))
        .split("\n")
        .flatMap((line) => (line.startsWith("?") ? [line.slice(1)] : []));

// By name and with nothing else, as git's own fetch of a missing object is.
const bring = async (identity: RunnerIdentity, gitDir: string, url: string, objects: readonly string[], options: GitOptions = {}): Promise<void> => {
    await git(
        identity,
        gitDir,
        ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "--progress", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", "--filter=blob:none", url, ...objects],
        options,
    );
};

/** Brings every file the trees of `commits` hold and the first download left out: what a checkout of one, or a rebase onto it, reads. */
export const bringFilesOf = async (
    identity: RunnerIdentity,
    gitDir: string,
    url: string,
    commits: readonly string[],
    options: GitOptions,
): Promise<void> => {
    const missing = await missingFrom(identity, gitDir, ["--no-walk", ...commits]);
    for (let at = 0; at < missing.length; at += NAMED_AT_ONCE) {
        await bring(identity, gitDir, url, missing.slice(at, at + NAMED_AT_ONCE), options);
    }
};

// Nothing is missing any more, so no git here looks for it elsewhere.
const makeWhole = async (identity: RunnerIdentity, gitDir: string): Promise<void> => {
    const keys = await git(identity, gitDir, ["config", "--local", "--name-only", "--get-regexp", String.raw`^remote\..*\.promisor$`]);
    for (const key of new Set(keys.split("\n").filter((line) => line !== ""))) {
        await git(identity, gitDir, ["config", "--local", "--remove-section", key.slice(0, -".promisor".length)]);
    }
};

interface OldFile {
    readonly id: string;
    readonly path: string;
}

// `:100644 100644 <before> <after> M\t<path>`, a change as `git log --raw` has it.
const CHANGE = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) \w+\t(.+)$/gm;

// The missing files with the paths they stood at, the most revised path first and its newest version first. One git names
// no path for (it came in with a merge) comes last, as a path of its own.
const byPath = async (identity: RunnerIdentity, gitDir: string, missing: readonly string[]): Promise<OldFile[]> => {
    const unnamed = new Set(missing);
    const versions = new Map<string, OldFile[]>();
    const commits = Number(await git(identity, gitDir, ["rev-list", "--count", "--all"]));
    for (let at = 0; at < commits && unnamed.size > 0; at += COMMITS_AT_ONCE) {
        const page = ["--all", `--skip=${at}`, `--max-count=${COMMITS_AT_ONCE}`];
        // The order is a saving, never a need: a page too long to hold leaves its files unnamed.
        const changes = await git(identity, gitDir, ["log", ...page, "--format=", "--raw", "--no-abbrev", "--no-renames", "--diff-filter=AM"]).catch(() => "");
        for (const [, id = "", path = ""] of changes.matchAll(CHANGE)) {
            if (unnamed.delete(id)) {
                const known = versions.get(path) ?? [];
                known.push({ id, path });
                versions.set(path, known);
            }
        }
    }
    return [...[...versions.values()].toSorted((one, other) => other.length - one.length).flat(), ...[...unnamed].map((id) => ({ id, path: id }))];
};

const batchFrom = (files: readonly OldFile[], at: number, size: number): string[] => {
    const paths = new Set<string>();
    const batch: string[] = [];
    for (const { id, path } of files.slice(at, at + size)) {
        paths.add(path);
        if (paths.size > PATHS_AT_ONCE) {
            break;
        }
        batch.push(id);
    }
    return batch;
};

/**
 * Brings the rest of a repository's big old files, a batch at a time, each kept whatever becomes of the next, and answers
 * how many came. `clear` is waited on before each: the link is a turn's first.
 */
export const bringTheRest = async (identity: RunnerIdentity, gitDir: string, url: string, clear: () => Promise<void>): Promise<number> => {
    const missing = await missingFrom(identity, gitDir, ["--all"]);
    if (missing.length === 0) {
        await makeWhole(identity, gitDir);
        return 0;
    }
    const files = await byPath(identity, gitDir, missing);
    let brought = 0;
    let size = FIRST_BATCH;
    while (brought < files.length) {
        await clear();
        const batch = batchFrom(files, brought, size);
        const from = Date.now();
        await bring(identity, gitDir, url, batch);
        brought += batch.length;
        const fits = Math.round((batch.length * BATCH_MS) / Math.max(1, Date.now() - from));
        size = clamp(fits, 1, Math.min(NAMED_AT_ONCE, batch.length * 4));
    }
    // Asked again before it is called whole: a line fetched meanwhile may reach a file this list did not hold. One that
    // does leaves the repository as it is for the next time.
    if ((await missingFrom(identity, gitDir, ["--all"])).length === 0) {
        await makeWhole(identity, gitDir);
    }
    return brought;
};
