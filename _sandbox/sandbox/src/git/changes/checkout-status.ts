import { defaultGit, type GitRunner } from "@intentic/base/git";
import { readOnFeed, STATUS_AGE_MS } from "../feed/checkout-feed.js";
import { parseStatusV2, type StatusV2 } from "./changes-porcelain.js";

// ONE STATUS READING PER CHECKOUT, SHARED BY EVERYTHING THAT ASKS WHAT IT HOLDS UNCOMMITTED. The Changes panel, the
// shell-edit tracker, the review, the land standing, a landing's presence, a sync and a turn's checkpoint each asked git
// in a spelling of their own (`diff HEAD`, `ls-files --others`, three kinds of `status`), and each spelling walks the
// whole tree. Kept apart they shared nothing: one review after a file moved walked every repository of the conversation
// four times, most of them ones it never wrote in (2026-12-25, 30 of 37 git runs). Read once per change netd counted in
// the checkout (git/feed), and every one of those answers is taken from it.
//
// Not for what decides that work may be thrown away: a capture before a land or a retire asks git itself
// (git/remote/root-repo.ts).

// Checkouts whose ignored rows somebody asked for lately (an open review), by when. Their status names those too, which
// costs git nothing more: the same walk passes them (76 ms and 77 ms on 21,000 files). Every other checkout's is not made
// to, since a build's thousands of object files would each be a row to parse at every command.
const IGNORED_ASKED_MS = 10 * 60_000;
const ignoredAsked = new Map<string, number>();
const namesIgnored = (dir: string): boolean => Date.now() - (ignoredAsked.get(dir) ?? 0) < IGNORED_ASKED_MS;
const askIgnored = (dir: string): void => {
    const now = Date.now();
    for (const [asked, at] of ignoredAsked) {
        if (now - at >= IGNORED_ASKED_MS) {
            ignoredAsked.delete(asked);
        }
    }
    ignoredAsked.set(dir, now);
};

// `--no-ahead-behind`: no reader takes the counts, and git walks both histories for them.
const STATUS = ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "--no-ahead-behind", "-uall", "--find-renames"];

const readStatus = async (dir: string, git: GitRunner, ignored: boolean): Promise<StatusV2> => {
    const { ignored: rows, ...status } = parseStatusV2((await git(dir, ignored ? [...STATUS, "--ignored=matching"] : STATUS)).stdout);
    return ignored && rows !== undefined ? { ...status, ignored: rows } : status;
};

const readShared = async (dir: string, git: GitRunner): Promise<StatusV2> => {
    if (namesIgnored(dir)) {
        try {
            return await readStatus(dir, git, true);
            // allow(silent-catch): ignored rows past what one read may print cost the review its list of them, nobody else
            // their status; a git that fails for another reason fails again below.
        } catch {
            ignoredAsked.delete(dir);
        }
    }
    return readStatus(dir, git, false);
};

export const checkoutStatus = (dir: string, git: GitRunner = defaultGit, maxAgeMs: number = STATUS_AGE_MS): Promise<StatusV2> =>
    readOnFeed("status", dir, git, () => readShared(dir, git), maxAgeMs);

// The ignored rows of the checkout: a folder an ignore rule names as one `dir/` row git does not descend into, every
// other ignored file on its own. `maxAgeMs` is the asker's, since a file made in an ignored folder that also holds tracked
// ones moves no count.
export const ignoredRowsOf = async (dir: string, git: GitRunner, maxAgeMs: number): Promise<readonly string[]> => {
    askIgnored(dir);
    const { ignored } = await checkoutStatus(dir, git, maxAgeMs);
    // A status held from before anybody asked names none, once; the next one read does.
    return ignored ?? readOnFeed("ignored-rows", dir, git, async () => (await readStatus(dir, git, true)).ignored ?? [], maxAgeMs);
};

// Every tracked path the status names, both names of a rename.
export const changedPathsOf = (status: Pick<StatusV2, "conflicted" | "staged" | "unstaged">): string[] =>
    [...status.conflicted, ...status.staged, ...status.unstaged].flatMap((change) => (change.from === undefined ? [change.path] : [change.path, change.from]));

// Whether every tracked file reads as HEAD holds it.
export const atHead = (status: Pick<StatusV2, "conflicted" | "staged" | "unstaged">): boolean =>
    status.conflicted.length === 0 && status.staged.length === 0 && status.unstaged.length === 0;

// Whether the checkout holds nothing uncommitted at all.
export const isClean = (status: Pick<StatusV2, "conflicted" | "staged" | "unstaged" | "untracked">): boolean => atHead(status) && status.untracked.length === 0;

// Every path the checkout holds uncommitted, tracked or not.
export const uncommittedPaths = async (dir: string, git: GitRunner = defaultGit): Promise<ReadonlySet<string>> => {
    const status = await checkoutStatus(dir, git);
    return new Set([...changedPathsOf(status), ...status.untracked]);
};
