#!/usr/bin/env node
// Whether the checked-out commit may still be released, asked of git before a release is planned (release-plan.mjs) and
// again before it is cut (release-cut.sh). Each answer is about commits, never about whether main has moved.
//
// WHY NOT semantic-release's OWN RULE, which releases only while HEAD is main's newest commit. A release builds for
// twenty minutes and more, and main moves every half hour: six of the sixteen releases built and Windows-tested in the
// week of 2026-12-16 were thrown away at the last step because somebody had pushed meanwhile. A commit that passed every
// gate is no worse for a newer one existing. What a release does need is that it is on main, and that nothing newer
// than it already went out, or a user's next update would take work away from them.
//
//   node release-standing.mjs <version>     prints `cut`, `resume` or `stand-down <why>`
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/u;

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const isAncestor = (cwd, older, newer) => {
    try {
        git(cwd, "merge-base", "--is-ancestor", older, newer);
        return true;
    } catch (error) {
        // 1 is git's "no"; anything else (a commit this clone does not hold) is not an answer.
        if (error.status === 1) {
            return false;
        }
        throw error;
    }
};

/** The newest `vX.Y.Z` tag this clone holds, wherever it points, or undefined. */
export const newestReleaseTag = (cwd) =>
    git(cwd, "tag", "--list", "v*")
        .split("\n")
        .filter((tag) => RELEASE_TAG.test(tag))
        .toSorted((a, b) => {
            const [left, right] = [a, b].map((tag) => RELEASE_TAG.exec(tag).slice(1).map(Number));
            return right[0] - left[0] || right[1] - left[1] || right[2] - left[2];
        })[0];

/**
 * Where HEAD stands, as `{ verdict, why }`. `version` undefined asks for the plan: may anything be released from here?
 *   cut         HEAD is on main and contains the newest release
 *   resume      v<version> is already this commit: an earlier attempt tagged it and did not finish
 *   stand-down  releasing it would undo a newer release, or it is not on main any more
 */
export const standing = ({ cwd = process.cwd(), version, main = "refs/remotes/origin/main" } = {}) => {
    const head = git(cwd, "rev-parse", "HEAD");
    if (!isAncestor(cwd, head, main)) {
        return { verdict: "stand-down", why: `${head.slice(0, 9)} is not on main any more` };
    }
    const newest = newestReleaseTag(cwd);
    if (newest === undefined) {
        return { verdict: "cut", why: "nothing has been released yet" };
    }
    const at = git(cwd, "rev-parse", `${newest}^{commit}`);
    if (version !== undefined && newest === `v${version}` && at === head) {
        return { verdict: "resume", why: `${newest} is this commit's own tag, from an attempt that did not finish` };
    }
    if (!isAncestor(cwd, at, head)) {
        return { verdict: "stand-down", why: `${newest} went out from ${at.slice(0, 9)}, which ${head.slice(0, 9)} does not contain` };
    }
    if (version !== undefined && git(cwd, "tag", "--list", `v${version}`) !== "") {
        return { verdict: "stand-down", why: `v${version} already names another commit` };
    }
    return { verdict: "cut", why: `${newest} is behind it` };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const version = process.argv[2];
    if (version === undefined) {
        process.stderr.write("usage: release-standing.mjs <version>\n");
        process.exit(2);
    }
    // As main and the tags are now, not as this job found them when it started.
    git(process.cwd(), "fetch", "--quiet", "--tags", "origin", "+refs/heads/main:refs/remotes/origin/main");
    const { verdict, why } = standing({ version });
    process.stderr.write(`release-standing: ${verdict}: ${why}\n`);
    process.stdout.write(verdict === "stand-down" ? `stand-down ${why}\n` : `${verdict}\n`);
}
