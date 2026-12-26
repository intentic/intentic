import { createHash } from "node:crypto";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { isAncestor, mergeBaseOf } from "../../git/feed/ancestry.js";
import { keptBySha } from "../../git/feed/by-sha.js";

// Where absorbed agent work landed in the user's own history: once a path's content matches main's HEAD
// (agent-changes.ts presentInMain), the newest commit in landedHead..HEAD to touch it is reported as the carrier, not
// necessarily the author. A path the span can't account for is reported, never guessed at.

export interface HistoryCommit {
    readonly sha: string;
    readonly short: string;
    readonly subject: string;
    readonly author: string;
    // Author time in ms, the unit every timestamp on this wire uses (commitLog converts the same way).
    readonly at: number;
    // Paths this commit is the newest carrier of; disjoint across returned commits, so counts sum to the work.
    readonly paths: readonly string[];
}

// Chunked so a large landing's pathspecs don't become one giant argv; a commit spanning chunks is merged by sha below.
// Every chunk walks the whole span again, so as many to one as agent-changes.ts names to one `diff` (NAMED_PATHS).
const PATH_CHUNK = 500;

// landedHead if still an ancestor of head; otherwise the merge-base, the newest commit a rewritten main (amend, rebase)
// still shares with it. Unresolvable returns undefined, never a guess.
export const historySpanStart = async (dir: string, landedHead: string, head: string, git: GitRunner = defaultGit): Promise<string | undefined> => {
    if (await isAncestor(dir, landedHead, head, git)) {
        return landedHead;
    }
    // A pruned object or unrelated history has none: same verdict origins.ts reaches, so this landing goes unattributed.
    return mergeBaseOf(dir, head, landedHead, git);
};

// One `git log` record, NUL-separated header then paths (`-z`); the header must end in NUL too.
// - `--format=`, not `--pretty=format:`: the latter drops the header's closing NUL, losing each commit's first path
// - `--full-history` since default simplification prunes commits; `--diff-merges=first-parent` covers merged-in work
const RS = "\x1e";
const US = "\x1f";

const parseRecord = (record: string): { commit: Omit<HistoryCommit, "paths">; paths: readonly string[] } | undefined => {
    const [header, ...rest] = record.split("\0");
    if (header === undefined) {
        return undefined;
    }
    const fields = header.split(US);
    if (fields.length < 5) {
        return undefined;
    }
    const [sha, short, author, at] = fields;
    if (sha === undefined || sha === "") {
        return undefined;
    }
    return {
        // Subject is last, so anything in it resembling a separator joins back on instead of truncating the message.
        commit: { sha, short: short ?? "", subject: fields.slice(4).join(US), author: author ?? "", at: Number(at ?? "0") * 1000 },
        // Each path is its own allocation, not a record slice: these outlive the call frame (materializedPaths).
        paths: rest.map((path) => Buffer.from(path.startsWith("\n") ? path.slice(1) : path, "utf8").toString("utf8")).filter((path) => path !== ""),
    };
};

// Every commit in from..head naming one of `paths`, each holding only those it is the newest there to name.
const walkSpan = async (dir: string, from: string, head: string, paths: readonly string[], git: GitRunner): Promise<readonly HistoryCommit[]> => {
    const format = `${RS}%H${US}%h${US}%an${US}%at${US}%s`;
    // `git log` answers newest first and no path is in two chunks, so the first commit to name a path is its carrier.
    const claimed = new Set<string>();
    const carried = new Map<string, HistoryCommit & { readonly paths: string[] }>();
    for (let cursor = 0; cursor < paths.length; cursor += PATH_CHUNK) {
        const { stdout } = await git(dir, [
            "log",
            "--full-history",
            "--diff-merges=first-parent",
            "--name-only",
            "-z",
            `--format=${format}`,
            `${from}..${head}`,
            "--",
            ...paths.slice(cursor, cursor + PATH_CHUNK),
        ]);
        for (const record of stdout.split(RS)) {
            const parsed = record === "" ? undefined : parseRecord(record);
            const mine = parsed?.paths.filter((path) => !claimed.has(path)) ?? [];
            if (parsed === undefined || mine.length === 0) {
                continue;
            }
            for (const path of mine) {
                claimed.add(path);
            }
            const held = carried.get(parsed.commit.sha);
            if (held === undefined) {
                carried.set(parsed.commit.sha, { ...parsed.commit, paths: mine });
            } else {
                held.paths.push(...mine);
            }
        }
    }
    return [...carried.values()];
};

// What a span's last walk found, and at which head. Main gains a commit every few minutes, and a head that
// descends from the last one is answered by walking only what it gained: 17 ms, where the whole span of a three-month-old landing took 1.5 s, and
// 6 s off a cold disk (2026-12-26). Walked whole again after an hour, for what readBySha's own age is there for.
interface Walked {
    readonly head: string;
    readonly at: number;
    readonly commits: readonly HistoryCommit[];
}
const WALK_AGE_MS = 60 * 60_000;
const WALKS_KEPT = 500;
const walks = new Map<string, Walked>();

// The commits main gained, then the ones found before, less the paths a gained commit has touched since.
const newestFirst = (gained: readonly HistoryCommit[], before: readonly HistoryCommit[]): readonly HistoryCommit[] => {
    const claimed = new Set(gained.flatMap(({ paths }) => paths));
    return [
        ...gained,
        ...before.flatMap((commit) => {
            const paths = commit.paths.filter((path) => !claimed.has(path));
            return paths.length === 0 ? [] : [{ ...commit, paths }];
        }),
    ];
};

// Each commit holds only the paths it's the newest carrier of, so counts across commits sum to the work, not
// double-count. `paths` must already be the absorbed set.
export const commitsCarrying = async (
    dir: string,
    from: string,
    head: string,
    paths: readonly string[],
    git: GitRunner = defaultGit,
): Promise<readonly HistoryCommit[]> => {
    if (paths.length === 0) {
        return [];
    }
    if (!keptBySha([from, head], git)) {
        return walkSpan(dir, from, head, paths, git);
    }
    const key = `${dir}\u0000${from}\u0000${createHash("sha1").update(paths.join("\u0000")).digest("hex")}`;
    const held = walks.get(key);
    const stands = held !== undefined && Date.now() - held.at < WALK_AGE_MS && (await isAncestor(dir, held.head, head, git));
    const commits = stands
        ? newestFirst(held.head === head ? [] : await walkSpan(dir, held.head, head, paths, git), held.commits)
        : await walkSpan(dir, from, head, paths, git);
    walks.delete(key);
    walks.set(key, { head, at: stands ? held.at : Date.now(), commits });
    const [oldest] = walks.keys();
    if (walks.size > WALKS_KEPT && oldest !== undefined) {
        walks.delete(oldest);
    }
    return commits;
};
