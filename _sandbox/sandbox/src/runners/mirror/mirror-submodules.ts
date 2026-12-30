import { keyedLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { defaultGit } from "@intentic/base/git";
import { repoAndSubmodule, runnerGitUrl, runnerSubmodule, submoduleWithin } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { submoduleNames } from "../../git/gitlinks/gitlinks.js";
import { childOf, isStore, type MainSide, makeStore } from "../../git/gitlinks/submodule-place.js";
import { noteTold } from "../../git/gitlinks/placed-submodule.js";
import { statesToTell } from "../../git/gitlinks/submodule-state.js";
import { hasCommit, keptFor, keptRef, keptSubmodules, LEFT, leaveState, SENT } from "../../git/gitlinks/submodule-store.js";
import { ROOT_REPO } from "../../workspace/layout/repo-discovery.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { deliveredRef, git, type SyncRepo, type SyncSay } from "./mirror-git.js";
import type { Mirror } from "./mirror-tree.js";

/* THE SUBMODULES OF THE PARENT'S REPOSITORIES ON A RUNNER (2026-12-30). Nobody works in the copy of the parent's main lines,
   so none is checked out there: only the repository behind each is kept, where git keeps one (git/gitlinks/submodule-place.ts).
   A conversation's checkout is filled from it as it is in the parent (conversations/worktrees/lifecycle/submodules.ts), and what a turn commits
   there is copied to it by the same capture. What crosses the link is commits, by the parent's git door, each submodule
   asked for by the names it goes under. The parent says which it keeps: one it never fetched stays an empty folder on both.
   Edits no commit took cross as one too (git/gitlinks/submodule-state.ts), each way, and are open edits again where they arrive. */

// Where a commit the parent's branches record is held here, and by it known to be the parent's.
const FROM_PARENT = "refs/runner-parent/submodule/";

// By store: two conversations' pulls that want one submodule bring it once.
const fetching = keyedLock<string>();

// The commits whose submodules were all found here, by the git dir they are of. Asked on every pull of every repo, and a commit's own never change.
const COMMITS_REMEMBERED = 500;
const complete = new Set<string>();

// The names a commit's `.gitmodules` declares its submodules under, each with the commit it records.
const recordedIn = async (gitDir: string, tip: string): Promise<[name: string, commit: string][]> => {
    // a commit without the file, or with one git cannot read, has none to bring.
    const names = await submoduleNames(gitDir, defaultGit, { blob: `${tip}:.gitmodules` }).catch(() => new Map<string, string>());
    if (names.size === 0) {
        return [];
    }
    const { stdout } = await defaultGit(gitDir, ["ls-tree", "-z", tip, "--", ...names.keys()]);
    return stdout.split("\0").flatMap((entry): [string, string][] => {
        const [, commit, path] = /^160000 commit ([0-9a-f]+)\t(.+)$/su.exec(entry) ?? [];
        const name = path === undefined ? undefined : names.get(path);
        return commit === undefined || name === undefined ? [] : [[name, commit]];
    });
};

const lacking = async ({ store }: MainSide, commits: readonly string[]): Promise<string[]> => {
    if (!(await isStore(store))) {
        return [...commits];
    }
    const held = await Promise.all(commits.map((commit) => hasCommit(store, commit, defaultGit)));
    return commits.filter((_, at) => held[at] !== true);
};

// Its branches and tags as the parent has them, which a turn finds in its copy, and the commits asked for.
const LINES = ["heads", "remotes", "tags"].map((kind) => `+refs/${kind}/*:refs/${kind}/*`);

export interface SubmodulesOf {
    readonly identity: RunnerIdentity;
    readonly repo: SyncRepo;
    readonly mirror: Mirror;
    readonly say: SyncSay;
}

const bring = async ({ identity, repo, say }: SubmodulesOf, name: string, within: MainSide, side: MainSide, commits: readonly string[]): Promise<void> => {
    const missing = await lacking(side, commits);
    if (missing.length === 0) {
        return;
    }
    const id = runnerSubmodule(repo.repo, name);
    say(`${id}: fetching the submodule from the parent…`);
    await makeStore(within, side, { like: within.store }, defaultGit);
    const fetch = (wanted: readonly string[]): Promise<string> =>
        git(identity, side.store, [
            "fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--update-head-ok", runnerGitUrl(identity.parentUrl, id),
            ...LINES, ...wanted.map((commit) => `+${commit}:${FROM_PARENT}${commit}`),
        ]);
    await fetch(missing).catch(async (error: unknown) => {
        // One the parent lacks as well, which it said it recorded; its branches are of use without it.
        await fetch([]);
        say(`${id}: a commit the parent's branch records could not be had (${errorMessage(error)})`);
    });
};

/**
 * Brings the submodules the commits at `tips` record, and those inside them, into the repo's own place for each. One that
 * cannot be had is said and leaves the rest: a turn finds its folder as it would find one the parent never fetched.
 */
export const bringSubmodules = async (of: SubmodulesOf, tips: readonly string[]): Promise<void> => {
    const { repo, mirror, say } = of;
    const kept = new Set((repo.submodules ?? []).map(({ name }) => name));
    if (repo.repo === ROOT_REPO || kept.size === 0) {
        return;
    }
    const within = async (main: MainSide, outer: string, commits: readonly string[]): Promise<boolean> => {
        const due = commits.filter((commit) => !complete.has(`${main.store} ${commit}`));
        const wanted = new Map<string, Set<string>>();
        for (const tip of due) {
            for (const [name, commit] of await recordedIn(main.store, tip)) {
                wanted.set(name, (wanted.get(name) ?? new Set()).add(commit));
            }
        }
        let whole = true;
        for (const [name, recorded] of wanted) {
            const id = submoduleWithin(outer, name);
            const side = await childOf(main, undefined, name, defaultGit);
            if (side === undefined || !kept.has(id)) {
                // Not the parent's to give today; it may be by the next pull.
                whole = false;
                continue;
            }
            try {
                await fetching(side.store, () => bring(of, id, main, side, [...recorded]));
                const missing = new Set(await lacking(side, [...recorded]));
                const inside = await within(side, id, [...recorded].filter((commit) => !missing.has(commit)));
                whole = whole && inside && missing.size === 0;
            } catch (error) {
                whole = false;
                say(`${runnerSubmodule(repo.repo, id)}: the submodule could not be brought here (${errorMessage(error)}), its folder stays as it is`);
            }
        }
        if (whole) {
            if (complete.size > COMMITS_REMEMBERED) {
                complete.clear();
            }
            due.forEach((commit) => complete.add(`${main.store} ${commit}`));
        }
        return whole;
    };
    await within({ dir: mirror.dir, store: mirror.gitDir }, "", tips.filter((tip) => tip !== ""));
};

// Whether the parent has a commit already: it came from there, or went there.
const parentHas = async (store: string, commit: string): Promise<boolean> =>
    (await defaultGit(store, ["rev-list", "-n", "1", commit, "--not", "--branches", "--remotes", "--tags", `--glob=${FROM_PARENT}*`, "--glob=refs/runner-delivered/*"])).stdout.trim() === "";

/**
 * Sends the commits a conversation made in its submodules here to where the parent keeps each, under the same names. Asked
 * before the branch that records them goes, so the parent never has a pointer to a commit it lacks.
 */
export const sendSubmodules = async ({ identity, repo, mirror, say }: SubmodulesOf, conversationId: string): Promise<void> => {
    if (repo.repo === ROOT_REPO) {
        return;
    }
    const within = async (main: MainSide, outer: string): Promise<void> => {
        for (const { name, side } of await keptSubmodules(main, defaultGit)) {
            const id = submoduleWithin(outer, name);
            const due: string[] = [];
            for (const { sha, ref } of await keptFor(side.store, conversationId, defaultGit)) {
                if (ref === keptRef(conversationId, sha) && !(await parentHas(side.store, sha))) {
                    due.push(sha);
                }
            }
            if (due.length > 0) {
                if (repo.submodules === undefined) {
                    throw new Error(`${runnerSubmodule(repo.repo, id)}: this sandbox is too old to take the commits made in a submodule on a runner`);
                }
                say(`${runnerSubmodule(repo.repo, id)}: pushing ${due.length === 1 ? "a commit" : `${due.length} commits`}…`);
                await git(identity, side.store, ["push", "--no-verify", runnerGitUrl(identity.parentUrl, runnerSubmodule(repo.repo, id)), ...due.map((sha) => `+${sha}:${keptRef(conversationId, sha)}`)]);
                for (const sha of due) {
                    await git(identity, side.store, ["update-ref", `${deliveredRef(conversationId)}/${sha}`, sha]);
                }
            }
            await within(side, id);
        }
    };
    await within({ dir: mirror.dir, store: mirror.gitDir }, "");
};

// Where a submodule is kept here, by the names it goes under, made where this is the first of it.
const sideOf = async (main: MainSide, names: readonly string[]): Promise<MainSide | undefined> => {
    let at: MainSide = main;
    for (const name of names) {
        const side: MainSide | undefined = await childOf(at, undefined, name, defaultGit);
        if (side === undefined) {
            return undefined;
        }
        await makeStore(at, side, { like: at.store }, defaultGit);
        at = side;
    }
    return at;
};

/** Brings what a conversation has open in its submodules on the parent, for its checkout here to be put to (settleSubmodules). */
export const bringOpenEdits = async ({ identity, repo, mirror, say }: SubmodulesOf, conversationId: string): Promise<void> => {
    for (const { name, left } of repo.submodules ?? []) {
        if (left === undefined) {
            continue;
        }
        const id = runnerSubmodule(repo.repo, name);
        const side = await sideOf({ dir: mirror.dir, store: mirror.gitDir }, repoAndSubmodule(id).names);
        if (side === undefined) {
            continue;
        }
        const ref = keptRef(conversationId, SENT);
        if (await hasCommit(side.store, left, defaultGit)) {
            await git(identity, side.store, ["update-ref", ref, left]);
            continue;
        }
        say(`${id}: fetching the open edits…`);
        await git(identity, side.store, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", runnerGitUrl(identity.parentUrl, id), `+${left}:${ref}`]);
    }
};

/** Sends what a conversation has open in the submodules of its checkout here, where that changed since the parent last had it. */
export const sendOpenEdits = async ({ identity, repo, mirror, say }: SubmodulesOf, conversationId: string, checkout: string): Promise<void> => {
    if (repo.repo === ROOT_REPO) {
        return;
    }
    for (const { name, main, checkout: at, state, told } of await statesToTell({ checkout, main: { dir: mirror.dir, store: mirror.gitDir } }, defaultGit)) {
        if (state === told) {
            continue;
        }
        const id = runnerSubmodule(repo.repo, name);
        if (repo.submodules === undefined) {
            say(`${id}: this sandbox is too old to take open edits in a submodule, so they stay on the runner`);
            continue;
        }
        say(`${id}: pushing the open edits…`);
        await leaveState({ checkout: at, main }, conversationId, state, defaultGit);
        await git(identity, main.store, ["push", "--no-verify", runnerGitUrl(identity.parentUrl, id), `+${keptRef(conversationId, LEFT)}:${keptRef(conversationId, SENT)}`]);
        await noteTold(at, state);
    }
};
