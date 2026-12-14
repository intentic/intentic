import { exitCodeOf } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { BackupDestination, PullRequestRef } from "@intentic/sandbox-contract/schemas/git/backup";
import { readOnFeed } from "../../feed/checkout-feed.js";
import { parseRemote } from "../remote-urls.js";
import type { BackupPosition } from "./backup-schedule.js";

// THE PULL-REQUEST DESTINATION (settings `backupDestination: "pull-request"`): a branch is backed up onto a review branch
// beside the one it tracks, `intentic/<branch>` on the same remote, with a pull request from it into the tracked branch.
// The push itself is the one send (backup-send.ts) through the push run, so the repository's hook runs and the terminal
// shows it; the pull request is opened or found afterwards (backup-pull-request.ts) by whatever the boot wired to the
// host's API (forge/pull-requests.ts), else it is the host's page that opens one.
//
// Never forced: the local branch only ever builds on itself (following the remote merges, never rewrites:
// follow-upstream.ts), so every push of it fast-forwards the review branch, and a review branch the host deleted after a
// merge is simply created again by the next push. Once the pull request is merged on the host, following the remote
// brings the tracked branch back in, by a fast-forward after a merge commit or by a merge after a squash; either way
// what is saved here builds on what the review branch last had.

const REVIEW_PREFIX = "intentic/";

/** The review branch a local branch is backed up onto: `intentic/<branch>`. */
export const reviewBranchOf = (branch: string): string => `${REVIEW_PREFIX}${branch}`;

/** The tracked branch's own name on its remote: `origin/release/x` tracked from `origin` is `release/x`. */
const baseOf = (upstream: string, remote: string): string => (upstream.startsWith(`${remote}/`) ? upstream.slice(remote.length + 1) : upstream);

/** Where one branch's review lane runs: the local branch, its remote, the tracked branch and the review branch. */
export interface ReviewLane {
    readonly branch: string;
    readonly remote: string;
    // The remote-tracking ref it follows, such as origin/main.
    readonly upstream: string;
    // The tracked branch on the remote: what the pull request goes into.
    readonly base: string;
    // The review branch on the remote: what the pull request comes from.
    readonly review: string;
}

/** The lane of a branch that tracks one; undefined for a detached HEAD or a branch never published. */
export const laneOf = (position: Pick<BackupPosition, "branch" | "remote" | "upstream">): ReviewLane | undefined => {
    const { branch, remote, upstream } = position;
    if (branch === undefined || remote === undefined || upstream === undefined) {
        return undefined;
    }
    return { branch, remote, upstream, base: baseOf(upstream, remote), review: reviewBranchOf(branch) };
};

// The remote-tracking ref of the review branch, which every push of it moves (a clone's fetch refspec maps it).
const reviewRefOf = (lane: ReviewLane): string => `refs/remotes/${lane.remote}/${lane.review}`;

// A commit's full sha, or undefined when the ref names none.
const shaOf = async (dir: string, ref: string, git: GitRunner): Promise<string | undefined> => {
    try {
        return (await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).stdout.trim() || undefined;
    } catch {
        // allow(silent-catch): `--verify --quiet` fails, silently, exactly when the ref names no commit.
        return undefined;
    }
};

/** The review branch's tip as this checkout last saw it; undefined before its first push or after none. */
export const reviewTip = (dir: string, lane: ReviewLane, git: GitRunner = defaultGit): Promise<string | undefined> => shaOf(dir, reviewRefOf(lane), git);

// What is saved on the branch that neither the tracked branch nor the review branch has; undefined without a review
// branch, or when git cannot count.
const aheadOfBoth = async (dir: string, lane: ReviewLane, git: GitRunner): Promise<number | undefined> => {
    const tip = await reviewTip(dir, lane, git);
    if (tip === undefined) {
        return undefined;
    }
    try {
        const { stdout } = await git(dir, ["rev-list", "--count", `refs/heads/${lane.branch}`, "--not", lane.upstream, tip]);
        const ahead = Number(stdout.trim());
        return Number.isInteger(ahead) && ahead >= 0 ? ahead : undefined;
    } catch {
        // allow(silent-catch): a count git could not make leaves the one against the tracked branch, which sends.
        return undefined;
    }
};

/**
 * The position with `ahead` counted as the pull-request destination reads it: what is saved here that neither the
 * tracked branch nor the review branch has. Without a review branch yet, or when git cannot count, it stays the count
 * against the tracked branch, which sends rather than reads as backed up. Kept per change of the checkout, as the
 * position itself is (git/feed readOnFeed); a runner of the caller's own reads afresh.
 */
export const reviewPosition = async (dir: string, position: BackupPosition, git: GitRunner = defaultGit): Promise<BackupPosition> => {
    const lane = laneOf(position);
    if (lane === undefined || position.ahead === 0) {
        return position;
    }
    const ahead = await readOnFeed(`review-ahead\u0000${lane.branch}\u0000${lane.upstream}`, dir, git, () => aheadOfBoth(dir, lane, git));
    return ahead === undefined ? position : { ...position, ahead };
};

// Subjects listed in a pull request's description; more than this reads as "and N more".
const LISTED = 20;

/** What the review branch holds that its base has not: the subjects of its newest commits, newest first. */
export interface PendingReview {
    // Up to LISTED of them, and one more when there are more.
    readonly subjects: readonly string[];
}

// Whether merging `tip` into `upstream` would change anything: its work is already there when the merge's files are the
// upstream's own. Read by content, not ancestry, so a squash merged on the host counts as merged even before following
// brings it back in. A merge that clashes changes something by definition.
const addsTo = async (dir: string, upstream: string, tip: string, git: GitRunner): Promise<boolean> => {
    let merged: string;
    try {
        merged = (await git(dir, ["merge-tree", "--write-tree", "--no-messages", upstream, tip])).stdout.split("\n")[0]?.trim() ?? "";
    } catch (error) {
        if (exitCodeOf(error) === 1) {
            return true;
        }
        throw error;
    }
    return merged !== (await git(dir, ["rev-parse", `${upstream}^{tree}`])).stdout.trim();
};

/**
 * Whether the review branch has anything for somebody to review: work the tracked branch does not have yet. A review
 * branch whose work was merged (by a merge commit, or squashed) has none, and needs no pull request open.
 */
export const pendingReview = async (dir: string, lane: ReviewLane, git: GitRunner = defaultGit): Promise<PendingReview | undefined> => {
    const tip = await reviewTip(dir, lane, git);
    if (tip === undefined || !(await addsTo(dir, lane.upstream, tip, git))) {
        return undefined;
    }
    return { subjects: await newSubjects(dir, lane, tip, git) };
};

// The subjects of the commits since the branch last caught up with the tracked one, newest first: along its own line
// back to the first merge, which after a squash merged on the host is where its earlier work came back in. A branch
// that never caught up lists everything it has; one whose tip is the merge lists the work it brought, merges left out.
const newSubjects = async (dir: string, lane: ReviewLane, tip: string, git: GitRunner): Promise<readonly string[]> => {
    const range = `${lane.upstream}..${tip}`;
    const { stdout } = await git(dir, ["log", "--first-parent", `--max-count=${LISTED + 1}`, "--format=%P%x1f%s", range]);
    const since: string[] = [];
    for (const line of stdout.split("\n").filter((entry) => entry !== "")) {
        const [parents = "", subject = ""] = line.split("\u001f");
        if (parents.trim().includes(" ")) {
            break;
        }
        since.push(subject);
    }
    if (since.length > 0) {
        return since;
    }
    const all = await git(dir, ["log", "--no-merges", `--max-count=${LISTED + 1}`, "--format=%s", range]);
    return all.stdout.split("\n").filter((entry) => entry.trim() !== "");
};

/** A pull request's title and description. */
export interface PullRequestText {
    readonly title: string;
    readonly body: string;
}

/** The title and description of a pull request for what is pending. */
export const pullRequestText = (pending: PendingReview): PullRequestText => {
    const listed = pending.subjects.slice(0, LISTED);
    const [newest] = listed;
    const title = newest === undefined ? "Changes saved in Intentic" : listed.length > 1 ? `${newest} (and more)` : newest;
    const body = [
        "Saved in Intentic and sent here for review.",
        "",
        ...listed.map((subject) => `- ${subject}`),
        ...(pending.subjects.length > LISTED ? ["- and more before these"] : []),
        "",
        "Versions saved after this are added to this pull request until it is merged. Once it is, the sandbox brings it back by itself.",
    ].join("\n");
    return { title, body };
};

/** The kind of host a remote is on, for the page that opens a pull request there. */
export type ReviewHost = "github" | "gitlab" | "bitbucket";

const hostKindOf = (host: string): ReviewHost => {
    if (host === "bitbucket.org") {
        return "bitbucket";
    }
    // GitHub's form is also Gitea's and Forgejo's; a self-hosted GitLab usually says so in its name, else its account says.
    return /(^|\.)gitlab\./u.test(`.${host}`) ? "gitlab" : "github";
};

// A branch name in a URL path, its slashes kept.
const pathOf = (name: string): string => name.split("/").map(encodeURIComponent).join("/");

export interface CompareAsk {
    readonly remoteUrl: string;
    // The review branch, and the branch it asks to go into.
    readonly branch: string;
    readonly base: string;
}

/** What a host is asked to open: from the review branch into its base, with the pull request's own words. */
export interface PullRequestAsk extends CompareAsk, PullRequestText {}

/** Opens or finds the pull request a review branch needs (forge/pull-requests.ts pullRequestFor, as the boot wires it). */
export type PullRequestOpener = (ask: PullRequestAsk) => Promise<PullRequestRef | undefined>;

/** Writes settings `backupDestination` through the settings store (as the boot wires it). */
export type DestinationWriter = (destination: BackupDestination) => Promise<void>;

/**
 * The host's own page that opens a pull request from the review branch into its base, `opened: false`: what a person
 * gets when no account can ask the host for one. `kind` and `origin` (`https://gitlab.example.com`) come from a connected
 * account when one serves the host; else both are read off the remote's address. Undefined for a remote with no web
 * page (a local path).
 */
export const compareRef = (ask: CompareAsk, kind?: ReviewHost, origin?: string): PullRequestRef | undefined => {
    const remote = parseRemote(ask.remoteUrl);
    if (remote === undefined) {
        return undefined;
    }
    const web = origin ?? `${/^http:\/\//iu.test(ask.remoteUrl.trim()) ? "http" : "https"}://${remote.host}`;
    const page = `${web}/${remote.project}`;
    const query = (pairs: readonly (readonly [string, string])[]): string => pairs.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join("&");
    const url = {
        github: `${page}/compare/${pathOf(ask.base)}...${pathOf(ask.branch)}?expand=1`,
        gitlab: `${page}/-/merge_requests/new?${query([
            ["merge_request[source_branch]", ask.branch],
            ["merge_request[target_branch]", ask.base],
        ])}`,
        bitbucket: `${page}/pull-requests/new?${query([
            ["source", ask.branch],
            ["dest", ask.base],
        ])}`,
    }[kind ?? hostKindOf(remote.host)];
    return { url, branch: ask.branch, base: ask.base, opened: false };
};
