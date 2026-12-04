// THE LAST RELEASE a checkout is judged against: the newest vX.Y.Z tag this commit descends from. A copy of that release
// is out there whatever a later commit says, so the checks that guard what it shipped (contract-shrink.mjs's lagging
// doors, stored-history.mjs) compare with it. The tag is read from the checkout, or, in a shallow clone that has none
// (CI's preflight), the newest one origin lists is fetched alone. INTENTIC_RELEASE_REF names another ref to compare with.
import { spawnSync } from "node:child_process";
import { compareReleases } from "./peer-floors.mjs";
import { root } from "./repo.mjs";

export const RELEASE_REF_ENV = "INTENTIC_RELEASE_REF";
const RELEASE_TAG = /^v(\d+\.\d+\.\d+)$/u;
const NETWORK_MS = 30_000;
const LOCK_RETRY_MS = 500;

// A git call in `cwd`, uncached (a fetch below changes what it answers); undefined when it fails.
const gitAt = (cwd, args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    return result.status === 0 ? result.stdout : undefined;
};

// A network git call with a deadline, no credential prompt and git's own (untranslated) words, as spawnSync's result.
const remoteRun = (cwd, args) =>
    spawnSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: NETWORK_MS,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });

// A network git call's output; undefined when it fails or runs out.
const remoteGit = (cwd, args) => {
    const result = remoteRun(cwd, args);
    return result.status === 0 ? result.stdout : undefined;
};

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// What git says when another process holds a lock it needs: `.git/shallow.lock`, or the tag's ref lock.
const LOCK_HELD = /\.lock'?: File exists/u;

// Whether `tag` is here, fetched alone if it was not. The checks that compare with the release run side by side, each
// fetching the same tag into the same shallow clone, and git refuses a second fetch while the first holds the clone's
// shallow.lock: that one is waited out, for as long as one fetch may take, rather than read as no release.
const fetchedTag = (cwd, tag, present) => {
    const deadline = Date.now() + NETWORK_MS;
    while (!present(tag)) {
        const fetched = remoteRun(cwd, ["fetch", "--no-tags", "--depth=1", "origin", `refs/tags/${tag}:refs/tags/${tag}`]);
        if (fetched.status === 0) {
            return true;
        }
        if (!LOCK_HELD.test(fetched.stderr ?? "") || Date.now() >= deadline) {
            return present(tag);
        }
        pause(LOCK_RETRY_MS);
    }
    return true;
};

const newestTag = (names) =>
    names.filter((name) => RELEASE_TAG.test(name)).toSorted((a, b) => compareReleases(RELEASE_TAG.exec(b)[1], RELEASE_TAG.exec(a)[1]))[0];

// The ref to compare with, or undefined when none can be had. A full history answers with the newest release this
// commit descends from (a branch cut before a release is not judged against what that release added). A shallow one
// cannot tell descent, so it takes the newest release origin lists: main is always ahead of its last release.
export const lastRelease = (cwd = root) => {
    const git = (...args) => gitAt(cwd, args);
    const present = (ref) => git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`) !== undefined;
    const named = process.env[RELEASE_REF_ENV]?.trim();
    if (named !== undefined && named !== "") {
        return present(named) ? named : undefined;
    }
    if (git("rev-parse", "--is-shallow-repository")?.trim() !== "true") {
        const described = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*.[0-9]*.[0-9]*", "HEAD")?.trim();
        if (described !== undefined && RELEASE_TAG.test(described)) {
            return described;
        }
    }
    const listed = remoteGit(cwd, ["ls-remote", "--tags", "--refs", "origin", "v*"]);
    const remote = newestTag((listed ?? "").split("\n").map((line) => line.split("refs/tags/")[1]?.trim() ?? ""));
    if (remote !== undefined && fetchedTag(cwd, remote, present)) {
        return remote;
    }
    return newestTag((git("tag", "--list", "v*") ?? "").split("\n").map((name) => name.trim()));
};
