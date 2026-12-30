import { mkdir, rm, rmdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type { GitRunner } from "@intentic/base/git";
import { headSha } from "../../../git/changes/changes.js";
import { parseRawRows, type RawRow } from "../../../git/changes/changes-porcelain.js";
import { pruneEmptiedDirs } from "../../../git/changes/changes-index.js";
import { isAncestor } from "../../../git/feed/ancestry.js";
import { withPrivateIndex } from "../../../git/git.js";
import { moveFolder } from "../../../git/gitlinks/adopt-submodule.js";
import { GITLINK_MODE, submoduleNames } from "../../../git/gitlinks/gitlinks.js";
import { childOf, isFreePlace, isStore, type MainSide, mainSideOf, nowMains, standsInside, withoutWorktree } from "../../../git/gitlinks/submodule-place.js";
import { declaredNames, hasCommit, pointersOf } from "../../../git/gitlinks/submodule-store.js";
import { headBranchIn, gitDirOf } from "../../../store/git/git-dir.js";
import { keepLocalFiles } from "../../worktrees/lifecycle/local-files.js";
import { isVacant } from "../../worktrees/lifecycle/rebuilt-checkout.js";
import { type Place, placeSubmodule, type SubmodulePlace, takeAway } from "../../worktrees/lifecycle/submodules.js";

// THE SUBMODULES A LAND CARRIES. `git apply` without the index passes a changed pointer over in silence, makes an empty
// folder of an added submodule and leaves a removed one standing, and what a commit of the tree records for a submodule is
// where its checkout stands. So a land that moved one used to say it had landed while the main line kept the old commit
// (2026-12-30). The submodule's checkout is moved, made or taken away instead: its commits are there already, copied by
// the capture before the land (git/gitlinks/submodule-store.ts).

const succeeds = (run: Promise<unknown>): Promise<boolean> =>
    run.then(
        () => true,
        () => false,
    );

// Forward only, and never over an open edit there: git refuses that itself. A branch somebody checked out moves up with it.
const movedTo = async (submodule: string, commit: string, was: string, git: GitRunner): Promise<boolean> => {
    const head = await headSha(submodule, git);
    if (head === commit) {
        return true;
    }
    const forward = head !== undefined && (await isAncestor(submodule, head, commit, git).catch(() => false));
    if (!forward && head !== was) {
        return false;
    }
    const gitDir = await gitDirOf(submodule);
    const branch = gitDir === undefined ? undefined : await headBranchIn(gitDir);
    if (branch !== undefined) {
        return forward && (await succeeds(git(submodule, ["merge", "--ff-only", "--no-autostash", "-q", commit])));
    }
    return succeeds(git(submodule, ["checkout", "-q", "--detach", "--no-recurse-submodules", commit]));
};

// The settings `git submodule update` and `git fetch` there look for, from the `.gitmodules` that landed. Git reads which
// submodules there are off the index, which a land leaves alone: `tree` stands in for it.
const register = (dir: string, path: string, tree: string, git: GitRunner): Promise<void> =>
    withPrivateIndex(async (env) => {
        await git(dir, ["read-tree", tree], env);
        await git(dir, ["submodule", "init", "--", path], env);
        await git(dir, ["submodule", "sync", "--", path], env);
    });

type Said = Pick<SubmodulePlace, "id" | "repo" | "logger">;

/** Checks out in the main tree a submodule main keeps (submodule-place.ts), and those it holds of its own, as git would have; `tree` records it. */
const checkOutKept = async (within: MainSide, path: string, name: string, commit: string, tree: string, said: Said, git: GitRunner): Promise<boolean> => {
    const child = await childOf(within, path, name, git);
    if (child === undefined || !(await standsInside(within.dir, path)) || !(await isStore(child.store)) || !(await hasCommit(child.store, commit, git))) {
        return false;
    }
    const { dir, store } = child;
    await mkdir(dir, { recursive: true });
    await git("/", ["config", "-f", join(store, "config"), "core.worktree", relative(store, dir)]);
    await writeFile(join(dir, ".git"), `gitdir: ${store}\n`);
    await nowMains(store);
    // Forced: the index may be of the last time it was checked out, and the folder is empty.
    await git(dir, ["checkout", "-q", "-f", "--detach", "--no-recurse-submodules", commit]);
    await register(within.dir, path, tree, git).catch((error: unknown) =>
        said.logger.warn({ err: error, id: said.id, repo: said.repo, path }, "land: a submodule was added without the settings a later `git submodule update` reads"),
    );
    const names = await declaredNames(dir, git);
    for (const [inner, pointer] of await pointersOf(dir, git)) {
        // One main keeps nothing of stays an empty folder, as after a clone.
        await checkOutKept(child, inner, names.get(inner) ?? "", pointer, "HEAD", said, git);
    }
    return true;
};

type Kept = Pick<SubmodulePlace, "id" | "repo" | "historyRoot" | "logger">;

// A submodule's folder out of the main tree, its repository left where git leaves one after `git rm`.
const putAway = async (within: MainSide, path: string, name: string, about: Kept, git: GitRunner): Promise<void> => {
    const child = await mainSideOf(join(within.dir, path));
    if (child === undefined) {
        return;
    }
    const repo = `${about.repo}/${path}`;
    for (const [inner, innerName] of await declaredNames(child.dir, git)) {
        await putAway(child, inner, innerName, { ...about, repo }, git);
    }
    await keepLocalFiles({ worktree: child.dir, main: join(child.store, "none"), historyRoot: about.historyRoot, id: about.id ?? "main", repo, logger: about.logger }, git);
    if (child.store === join(child.dir, ".git")) {
        const place = join(within.store, "modules", name);
        await moveFolder(child.store, place);
        await withoutWorktree(place, git);
    } else {
        await withoutWorktree(child.store, git);
    }
    await rm(child.dir, { recursive: true, force: true });
    await pruneEmptiedDirs(within.dir, [path]);
};

const pointerAt = async (dir: string, path: string, git: GitRunner): Promise<string | undefined> =>
    /^160000 commit ([0-9a-f]+)\t/u.exec((await git(dir, ["ls-tree", "-z", "HEAD", "--", path])).stdout)?.[1];

// Never over an open edit, nor where somebody checked out another commit than the one that was removed.
const takenOutOfMain = async (within: MainSide, path: string, name: string, was: string, about: Kept, git: GitRunner): Promise<boolean> => {
    const target = join(within.dir, path);
    const head = await headSha(target, git);
    if (head !== was && head !== (await pointerAt(within.dir, path, git))) {
        return false;
    }
    if ((await git(target, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"])).stdout !== "") {
        return false;
    }
    if ((await gitDirOf(target)) === join(target, ".git") && !(await isFreePlace(within, name))) {
        return false;
    }
    await putAway(within, path, name, about, git);
    return true;
};

// The place a land writes into, with what it takes to tell the main tree from a conversation's checkout. For a submodule's
// own submodules, that submodule and where main keeps it.
interface Landing {
    readonly place: Place;
    readonly inMain: boolean;
    readonly tip: string;
}

const removed = async ({ place, inMain }: Landing, { path, srcSha }: RawRow, name: string, git: GitRunner): Promise<boolean> => {
    const target = join(place.checkout, path);
    if (!(await standsInside(place.checkout, path))) {
        return false;
    }
    if ((await gitDirOf(target)) === undefined) {
        // One never fetched is an empty folder; files that stand there are somebody's, and git said so already.
        await rmdir(target).catch(() => undefined);
        await pruneEmptiedDirs(place.checkout, [path]);
        return true;
    }
    return inMain ? takenOutOfMain(place.main, path, name, srcSha, place, git) : takeAway(place, path, git);
};

// An empty folder says nothing to a commit: the index is the only place that holds the pointer.
const recorded = async ({ place }: Landing, { path, dstSha }: RawRow, git: GitRunner): Promise<boolean> => {
    await git(place.checkout, ["update-index", "--add", "--cacheinfo", `${GITLINK_MODE},${dstSha},${path}`]);
    return true;
};

const added = async (landing: Landing, row: RawRow, name: string, git: GitRunner): Promise<boolean> => {
    const { place, inMain, tip } = landing;
    const { path, dstSha } = row;
    const target = join(place.checkout, path);
    if ((await gitDirOf(target)) !== undefined) {
        return movedTo(target, dstSha, dstSha, git);
    }
    if (!(await isVacant(target))) {
        return false;
    }
    const stands = inMain ? await checkOutKept(place.main, path, name, dstSha, tip, place, git) : await placeSubmodule(place, path, name, dstSha, git);
    return stands || recorded(landing, row, git);
};

const moved = async (landing: Landing, row: RawRow, name: string, git: GitRunner): Promise<boolean> => {
    const { place } = landing;
    const submodule = join(place.checkout, row.path);
    if ((await gitDirOf(submodule)) === undefined) {
        return recorded(landing, row, git);
    }
    const head = await headSha(submodule, git);
    const main = await childOf(place.main, row.path, name, git);
    if (!(await movedTo(submodule, row.dstSha, row.srcSha, git)) || main === undefined) {
        return false;
    }
    // Those inside it stand where they did: git moves none of them with it.
    const from = (await hasCommit(submodule, row.srcSha, git)) ? row.srcSha : head;
    const inside: Landing = { ...landing, place: { ...place, checkout: submodule, main, repo: `${place.repo}/${row.path}` }, tip: row.dstSha };
    return from === undefined || (await landIn(inside, from, git)).length === 0;
};

const landIn = async (landing: Landing, from: string, git: GitRunner): Promise<string[]> => {
    const { place, tip } = landing;
    const { stdout } = await git(place.checkout, ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none", from, tip]);
    const rows = parseRawRows(stdout).filter(({ srcMode, dstMode }) => srcMode === GITLINK_MODE || dstMode === GITLINK_MODE);
    if (rows.length === 0) {
        return [];
    }
    // a commit without the file declares none.
    const namesAt = (commit: string): Promise<ReadonlyMap<string, string>> => submoduleNames(place.checkout, git, { blob: `${commit}:.gitmodules` }).catch(() => new Map<string, string>());
    const [had, has] = [await namesAt(from), await namesAt(tip)];
    const unmoved: string[] = [];
    // Those that went before those that came: one moved to another folder is both, and one repository.
    for (const row of rows) {
        if (row.dstMode !== GITLINK_MODE && had.has(row.path) && !(await removed(landing, row, had.get(row.path) ?? "", git))) {
            unmoved.push(row.path);
        }
    }
    for (const row of rows) {
        const name = has.get(row.path) ?? "";
        if (row.dstMode !== GITLINK_MODE) {
            continue;
        }
        if (!(row.srcMode === GITLINK_MODE ? await moved(landing, row, name, git) : !has.has(row.path) || (await added(landing, row, name, git)))) {
            unmoved.push(row.path);
        }
    }
    return unmoved;
};

/**
 * Moves, adds and takes away the submodules of the tree at `place.checkout` as `from` to `tip` does; answers the paths
 * that could not be. A pointer no `.gitmodules` declares is no submodule, and one added is passed over.
 */
export const landSubmodules = async (place: SubmodulePlace, from: string, tip: string, git: GitRunner): Promise<string[]> => {
    const main = await mainSideOf(place.main);
    return main === undefined ? [] : landIn({ place: { ...place, main }, inMain: resolve(place.checkout) === resolve(place.main), tip }, from, git);
};
