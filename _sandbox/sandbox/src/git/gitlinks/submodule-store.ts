import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { GitRunner } from "@intentic/base/git";
import { checkedOutBranch, gitDirOf } from "../../store/git/git-dir.js";
import { adoptSubmodules } from "./adopt-submodule.js";
import { committedPointers, submoduleNames } from "./gitlinks.js";
import { placedCommit } from "./placed-submodule.js";
import { childOf, isStore, keptOnlySince, type MainSide, mainSideOf, makeStore, standsInside } from "./submodule-place.js";

// WHAT MAIN'S SUBMODULE KEEPS FOR A CONVERSATION. A conversation's copy of a submodule is a repository of its own
// (conversations/worktrees/lifecycle/submodules.ts), so a commit made there is nowhere else, and goes with the checkout. A
// pointer to it recorded on the conversation's branch would name a commit nobody can check out. So it is copied into the
// repository the main checkout keeps that submodule in (submodule-place.ts), made for it where the conversation added the
// submodule, under a ref of the conversation's own that no branch listing shows and no plain push sends.

export const KEPT_SUBMODULES = "refs/intentic/submodule/";
/** The ref in main's submodule that keeps something for a conversation: a commit by its sha, or what it left there. */
export const keptRef = (id: string, name: string): string => `${KEPT_SUBMODULES}${id}/${name}`;
// The state a conversation left the submodule in (submodule-state.ts): as its checkout was put away or it went to another
// machine, and as another machine, where it ran since, sent it here.
export const LEFT = "left";
export const SENT = "sent";

/** A checkout and the main side of the same repository. */
export interface CheckoutPair {
    readonly checkout: string;
    readonly main: MainSide;
}

// A blobless clone would ask its server for an object it lacks; here the answer is only whether it is there.
export const hasCommit = async (dir: string, sha: string, git: GitRunner): Promise<boolean> =>
    git(dir, ["cat-file", "-e", `${sha}^{commit}`], { GIT_NO_LAZY_FETCH: "1" }).then(
        () => true,
        () => false,
    );

// The declared submodules of the commit a checkout stands on, by path, with the commit each is recorded at.
export const pointersOf = async (checkout: string, git: GitRunner): Promise<ReadonlyMap<string, string>> =>
    (await pathExists(join(checkout, ".gitmodules"))) ? committedPointers(checkout, git) : new Map<string, string>();

/** The names a checkout declares its submodules under, by path; none where it declares none. */
export const declaredNames = async (checkout: string, git: GitRunner): Promise<ReadonlyMap<string, string>> =>
    (await pathExists(join(checkout, ".gitmodules"))) ? submoduleNames(checkout, git) : new Map<string, string>();

/** One submodule standing in a checkout, by its path and its name there; no main side where that name can be no place. */
export interface StandingSubmodule {
    readonly checkout: string;
    readonly path: string;
    readonly name: string;
    readonly main: MainSide | undefined;
}

/** The submodules a checkout declares that are repositories there now, whether or not a commit records them yet. */
export const standingSubmodules = async ({ checkout, main }: CheckoutPair, git: GitRunner): Promise<StandingSubmodule[]> => {
    const found: StandingSubmodule[] = [];
    for (const [path, name] of await declaredNames(checkout, git)) {
        if ((await standsInside(checkout, path)) && (await gitDirOf(join(checkout, path))) !== undefined) {
            found.push({ checkout: join(checkout, path), path, name, main: await childOf(main, path, name, git) });
        }
    }
    return found;
};

const copyAs = async ({ checkout, main }: CheckoutPair, refs: readonly string[], git: GitRunner): Promise<void> => {
    const from = await gitDirOf(checkout);
    if (from !== undefined && refs.length > 0) {
        await git(main.store, ["fetch", "-q", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules", "--no-tags", "--update-shallow", from, ...refs]);
    }
};

/** `commits` of a conversation's submodule copied into main's, each under a name of its own there, so none lets go of another. */
export const copyToMain = (pair: CheckoutPair, id: string, commits: readonly string[], git: GitRunner): Promise<void> =>
    copyAs(pair, [...new Set(commits)].map((commit) => `+${commit}:${keptRef(id, commit)}`), git);

/** The state of a conversation's submodule copied into main's, as the one it was left in. */
export const leaveState = (pair: CheckoutPair, id: string, state: string, git: GitRunner): Promise<void> => copyAs(pair, [`+${state}:${keptRef(id, LEFT)}`], git);

/** Every ref a submodule's store has for a conversation. */
export const keptFor = async (store: string, id: string, git: GitRunner): Promise<{ readonly sha: string; readonly ref: string }[]> =>
    (await git(store, ["for-each-ref", "--format=%(objectname) %(refname)", keptRef(id, "")])).stdout
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
            const [sha = "", ref = ""] = line.split(" ");
            return { sha, ref };
        });

const AGENT = "agent/";

// Whether the submodule stands, on no branch, at the very commit it was put at: read off two files, since it is what
// every capture asks of every submodule and nearly always finds.
const untouched = async (submodule: string): Promise<boolean> => {
    const placed = await placedCommit(submodule);
    return placed !== undefined && (await readFile(join(submodule, ".git", "HEAD"), "utf8").catch(undefinedIfMissing))?.trim() === placed;
};

const carryAll = async (pair: CheckoutPair, id: string, git: GitRunner): Promise<void> => {
    for (const { checkout, main } of await standingSubmodules(pair, git)) {
        if (main === undefined) {
            continue;
        }
        const head = (await untouched(checkout)) ? undefined : (await git(checkout, ["rev-parse", "-q", "--verify", "HEAD"]).catch(() => undefined))?.stdout.trim();
        if (head !== undefined && head !== (await placedCommit(checkout)) && !((await isStore(main.store)) && (await hasCommit(main.store, head, git)))) {
            // Before what is inside it: a store is never made around another one.
            await makeStore(pair.main, main, { like: checkout, from: checkout }, git);
            await copyToMain({ checkout, main }, id, [head], git);
        }
        await carryAll({ checkout, main }, id, git);
    }
};

/**
 * Copies the commit each submodule of a conversation's checkout stands on into main's, where the conversation moved or
 * added it. Asked before a capture records the pointer; `id` is the conversation its branch names by default. `main` is
 * the main checkout of the same repository.
 */
export const carrySubmoduleCommits = async ({ checkout, main }: { readonly checkout: string; readonly main: string }, git: GitRunner, id?: string): Promise<void> => {
    if (!(await pathExists(join(checkout, ".gitmodules")))) {
        return;
    }
    await adoptSubmodules(checkout, git);
    const branch = id === undefined ? await checkedOutBranch(checkout) : undefined;
    const owner = id ?? (branch?.startsWith(AGENT) === true ? branch.slice(AGENT.length) : undefined);
    const side = await mainSideOf(main);
    if (owner !== undefined && side !== undefined) {
        await carryAll({ checkout, main: side }, owner, git);
    }
};

// The names of the repositories kept under a git dir's `modules`, the ones inside those left to be asked of them. A name may
// be several folders deep, and what is no repository is one on the way to one.
const namesUnder = async (modules: string, above = ""): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of (await readdir(join(modules, above), { withFileTypes: true }).catch(undefinedIfMissing)) ?? []) {
        if (entry.isDirectory()) {
            const name = above === "" ? entry.name : `${above}/${entry.name}`;
            found.push(...((await isStore(join(modules, name))) ? [name] : await namesUnder(modules, name)));
        }
    }
    return found;
};

/** A submodule main keeps, whether or not its main line declares it: by its name, and its path where it is declared. */
export interface KeptSubmodule {
    readonly name: string;
    readonly path: string | undefined;
    readonly side: MainSide;
}

/** The submodules `main` keeps the repositories of, those inside them left to be asked of each. */
export const keptSubmodules = async (main: MainSide, git: GitRunner): Promise<KeptSubmodule[]> => {
    const found = new Map<string, KeptSubmodule>();
    // what a folder that is no checkout holds declares nothing.
    const declared = (await gitDirOf(main.dir)) === undefined ? [] : [...(await declaredNames(main.dir, git))];
    for (const [path, name] of declared) {
        const side = await childOf(main, path, name, git);
        if (side !== undefined && (await isStore(side.store))) {
            found.set(side.store, { name, path, side });
        }
    }
    for (const name of await namesUnder(join(main.store, "modules"))) {
        const side = await childOf(main, undefined, name, git);
        if (side !== undefined && !found.has(side.store)) {
            found.set(side.store, { name, path: undefined, side });
        }
    }
    return [...found.values()];
};

// Whether `within`'s history records `sha` for a submodule, and no ref in the submodule's store but `own` holds it.
const onlyCopy = async ({ within, store, path }: { readonly within: string; readonly store: string; readonly path: string | undefined }, sha: string, own: string, git: GitRunner): Promise<boolean> => {
    // a store with no commit checked out has no history to record anything.
    const recorded = await git(within, ["log", "-1", "--format=%H", `--find-object=${sha}`, "HEAD", ...(path === undefined ? [] : ["--", path])]).catch(() => undefined);
    if (recorded === undefined || recorded.stdout.trim() === "") {
        return false;
    }
    const { stdout } = await git(store, ["for-each-ref", "--contains", sha, "--format=%(refname)"]);
    return stdout.split("\n").every((ref) => ref === "" || ref === own);
};

// One this new may be a running capture's, whose commit is on its way there.
const JUST_MADE_MS = 10 * 60_000;

const dropIn = async (within: MainSide, id: string, git: GitRunner): Promise<void> => {
    for (const { path, side } of await keptSubmodules(within, git)) {
        const { store } = side;
        await dropIn(side, id, git);
        for (const { sha, ref } of await keptFor(store, id, git)) {
            const left = ref === keptRef(id, LEFT) || ref === keptRef(id, SENT);
            if (left || !(await onlyCopy({ within: within.store, store, path }, sha, ref, git))) {
                await git(store, ["update-ref", "-d", ref]);
            }
        }
        const unused = (await keptOnlySince(store)) < Date.now() - JUST_MADE_MS && (await git(store, ["for-each-ref", "--count=1"])).stdout === "";
        if (unused && (await namesUnder(join(store, "modules"))).length === 0) {
            await rm(store, { recursive: true, force: true });
        }
    }
};

/**
 * Lets go of what main's submodules keep for a conversation deleted for good. A commit the main line's history records
 * stays: once landed it may be the only copy there is.
 */
export const dropSubmoduleRefs = async (main: string, id: string, git: GitRunner): Promise<void> => {
    const side = await mainSideOf(main);
    if (side !== undefined) {
        await dropIn(side, id, git);
    }
};
