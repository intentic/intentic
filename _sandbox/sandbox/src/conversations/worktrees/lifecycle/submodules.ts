import { copyFile, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { isInside } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { GitRunner } from "@intentic/base/git";
import type { Logger } from "pino";
import { headSha } from "../../../git/changes/changes.js";
import { pruneEmptiedDirs } from "../../../git/changes/changes-index.js";
import { adoptSubmodules, moveFolder } from "../../../git/gitlinks/adopt-submodule.js";
import { notePlaced, noteTold, placedCommit, toldState } from "../../../git/gitlinks/placed-submodule.js";
import { childOf, formatOf, isStore, type MainSide, mainSideOf, makeStore, standsInside, withoutWorktree } from "../../../git/gitlinks/submodule-place.js";
import { openState, takeState } from "../../../git/gitlinks/submodule-state.js";
import { copyToMain, declaredNames, hasCommit, KEPT_SUBMODULES, keptFor, keptRef, LEFT, leaveState, pointersOf, SENT, standingSubmodules } from "../../../git/gitlinks/submodule-store.js";
import { gitDirOf } from "../../../store/git/git-dir.js";
import { holdsOwnWork, keepLocalFiles, KEPT_MANIFEST } from "./local-files.js";
import { isVacant } from "./rebuilt-checkout.js";
import { writeAlone } from "./shared-checkout.js";

/* A PROJECT'S SUBMODULES IN A CONVERSATION'S CHECKOUT (2026-12-30). `git worktree add` leaves every submodule an empty
 * folder, so a project that built in the main folder failed in every conversation, with nothing saying why. Each one the
 * main checkout holds is now put into the conversation's, taken from there: no network, no sign-in, and one the main
 * checkout does not hold stays as empty as it is there. T3 Code runs `git submodule update --init` at this point
 * (pingdotgg/t3code#7674), which asks the submodule's server.
 *
 * A REPOSITORY OF ITS OWN, whose `.git` is a folder in the checkout and which reads main's objects through `alternates`.
 * The two other shapes were tried and do damage. As a linked worktree of main's submodule it shares main's config, and a
 * `git submodule update` in the conversation wrote its own path there as core.worktree: the main folder's submodule then
 * answered every git command with "cannot chdir". With its git dir under the checkout's admin dir, where git puts one, it
 * needs a core.worktree naming the checkout, and the turn sees the checkout at /work, where the daemon sees the main one.
 *
 * WHAT A TURN DOES IN IT IS KEPT. A commit made there is copied into main's submodule, under refs/intentic/submodule/<id>/,
 * before a capture records it (git/gitlinks/submodule-store.ts) and before the checkout goes; edits no commit took go beside
 * it as .../<id>/left, and are open edits again when the conversation comes back. They follow it to another machine the
 * same way, as .../<id>/sent (runners/mirror/mirror-submodules.ts). One the turn added is kept likewise, where git keeps a
 * submodule nobody checked out (git/gitlinks/submodule-place.ts), and one it removed leaves the checkout with its folder.
 *
 * Root's own submodules are none of this: those are repositories of the workspace, which the composition checks out. */

export interface SubmodulePlace {
    // The checkout whose submodules are meant, and the main one of the same repository.
    readonly checkout: string;
    readonly main: string;
    // The conversation, whose commits are kept under its name; absent for a checkout nothing is written in (a base).
    readonly id?: string | undefined;
    readonly repo: string;
    // Object stores under it are not borrowed: a turn sees its own checkout there, not main's.
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// The same with what stands behind the main checkout, down to a submodule of a submodule.
export type Place = Omit<SubmodulePlace, "main"> & { readonly main: MainSide };

const withMain = async (place: SubmodulePlace): Promise<Place | undefined> => {
    const main = await mainSideOf(place.main);
    return main === undefined ? undefined : { ...place, main };
};

// Its git dir while it is being made: what a restart cut off is made again, since no turn has worked in it yet.
const PLACING = "intentic-placing";

const SUBMODULES_AT_ONCE = 4;

// The states waiting in the store for the conversation's checkout of it (submodule-store.ts).
const waitingFor = async ({ main: { store }, id }: Place, git: GitRunner): Promise<{ readonly left?: string | undefined; readonly sent?: string | undefined }> => {
    // a submodule a turn just added has no store yet.
    const kept = id === undefined || !(await isStore(store)) ? [] : await keptFor(store, id, git);
    const at = (name: string): string | undefined => kept.find(({ ref }) => ref === keptRef(id ?? "", name))?.sha;
    return { left: at(LEFT), sent: at(SENT) };
};

const forget = async ({ main, id }: Place, names: readonly string[], git: GitRunner): Promise<void> => {
    for (const name of names) {
        await git(main.store, ["update-ref", "-d", keptRef(id ?? "", name)]);
    }
};

// The folders a narrowed checkout holds, undefined for a whole one.
const coneOf = async (checkout: string, git: GitRunner): Promise<readonly string[] | undefined> => {
    const sparse = await git(checkout, ["config", "--bool", "core.sparseCheckout"]).then(
        ({ stdout }) => stdout.trim() === "true",
        () => false,
    );
    return sparse ? (await git(checkout, ["sparse-checkout", "list"])).stdout.split("\n").filter((line) => line !== "") : undefined;
};

const inCone = (cone: readonly string[] | undefined, path: string): boolean =>
    cone === undefined || cone.some((folder) => path === folder || path.startsWith(`${folder}/`) || folder.startsWith(`${path}/`));

const nested = (place: Place, path: string, main: MainSide): Place => ({
    ...place,
    checkout: join(place.checkout, path),
    main,
    repo: `${place.repo}/${path}`,
});

// The repository at `target`, with main's config, branches, tags and remotes, and no commit checked out yet.
const makeRepository = async (place: Place, commits: readonly string[], git: GitRunner): Promise<void> => {
    const { checkout: target, main, workspaceRoot } = place;
    const gitDir = join(target, ".git");
    const store = await realpath(main.store);
    await mkdir(gitDir, { recursive: true });
    await writeFile(join(gitDir, PLACING), "");
    await git(target, ["init", "-q", "--template=", ...(await formatOf(store, git))]);
    await copyFile(join(store, "config"), join(gitDir, "config"));
    // It names main's folder, and this one needs none. Git writes it anew on `git submodule update` wherever it is set, which
    // a jailed turn, whose config is read-only (git/jail-guard.ts), cannot.
    await withoutWorktree(gitDir, git);
    const borrowed = !isInside(await realpath(workspaceRoot).catch(() => workspaceRoot), store);
    if (borrowed) {
        const info = join(gitDir, "objects", "info");
        await mkdir(info, { recursive: true });
        await writeFile(join(info, "alternates"), `${join(store, "objects")}\n`);
    }
    const refs = ["heads", "remotes", "tags"].map((kind) => `+refs/${kind}/*:refs/${kind}/*`);
    const wanted = borrowed ? [] : commits.map((commit) => `+${commit}:${KEPT_SUBMODULES}${commit}`);
    await git(target, ["fetch", "-q", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules", "--update-shallow", "--update-head-ok", store, ...refs, ...wanted]);
};

// One submodule written into its empty folder. As it was left, where the conversation left something in it; else at the
// commit the branch records, or at the one main's stands on where main never fetched that.
const placeOne = async (place: Place, pointer: string, git: GitRunner): Promise<void> => {
    const { checkout: target, main, id } = place;
    const { store } = main;
    const { left, sent } = await waitingFor(place, git);
    const state = sent ?? left;
    const recorded = (await hasCommit(store, pointer, git)) ? pointer : await headSha(store, git);
    const commit = state === undefined ? recorded : (await git(store, ["rev-parse", `${state}^`])).stdout.trim();
    if (commit === undefined) {
        return;
    }
    await makeRepository(place, [commit, ...(state === undefined ? [] : [state])], git);
    await writeAlone(main.dir, target, state ?? commit, git);
    await git(target, ["update-ref", "--no-deref", "HEAD", commit]);
    if (state !== undefined) {
        await git(target, ["reset", "-q"]);
    }
    await (sent === undefined ? undefined : noteTold(target, sent));
    if (id !== undefined) {
        // Held in the store it is read from, whatever becomes of main's branches meanwhile.
        await git(store, ["update-ref", keptRef(id, commit), commit]);
        await forget(place, [...(left === undefined ? [] : [LEFT]), ...(sent === undefined ? [] : [SENT])], git);
    }
    await notePlaced(target, commit);
    await rm(join(target, ".git", PLACING), { force: true });
};

// One submodule brought to the commit the branch now records, if it stands where it was put. A turn's own commit or
// checkout stays, and so does an open edit the new commit has too.
const followOne = async (place: Place, pointer: string, placed: string | undefined, git: GitRunner): Promise<void> => {
    const { checkout: target, main, id } = place;
    const head = await headSha(target, git);
    if (head === pointer) {
        await (placed === head ? undefined : notePlaced(target, head));
        return;
    }
    if (head !== placed || !(await hasCommit(target, pointer, git))) {
        return;
    }
    try {
        await git(target, ["checkout", "-q", "--detach", "--no-recurse-submodules", pointer]);
    } catch {
        // git refused it whole; what stands there is still what was put there, so no capture takes it for an edit.
        return;
    }
    await (id === undefined ? undefined : git(main.store, ["update-ref", keptRef(id, pointer), pointer]));
    await notePlaced(target, pointer);
};

// What the conversation's last turn on another machine left open in it, taken over what stands here since before that. Edits
// made here that the other machine was never told of are kept in the store before they go.
const takeSent = async (place: Place, pointer: string, git: GitRunner): Promise<void> => {
    const { checkout: target, main, id, repo, logger } = place;
    const { left, sent } = await waitingFor(place, git);
    if (id === undefined || (left === undefined && sent === undefined)) {
        return;
    }
    const told = await toldState(target);
    if (sent !== undefined && sent !== told) {
        if (!(await hasCommit(target, sent, git))) {
            await git(target, ["fetch", "-q", "--no-write-fetch-head", "--no-auto-maintenance", "--no-recurse-submodules", "--update-shallow", main.store, `+${keptRef(id, SENT)}:${KEPT_SUBMODULES}${sent}`]);
        }
        const open = await openState(target, pointer, git);
        const keep = async (held: string): Promise<void> => {
            if (held === open && held !== told) {
                await copyToMain(place, id, [held], git);
                logger.warn({ id, repo, held, sent }, "agents: open edits in a submodule gave way to newer ones from another machine, and are kept in the main checkout's");
            }
        };
        await takeState(target, sent, keep, git);
        await noteTold(target, sent);
    }
    // Where it was left is where it stands, or was before a turn went on from there.
    await forget(place, [...(left === undefined ? [] : [LEFT]), ...(sent === undefined ? [] : [SENT])], git);
};

const settleOne = async (place: Place, pointer: string, git: GitRunner): Promise<void> => {
    const { checkout: target, main, repo, id, logger } = place;
    if (await pathExists(join(target, ".git", PLACING))) {
        await rm(target, { recursive: true, force: true });
    }
    if (await isVacant(target)) {
        if (!(await isStore(main.store))) {
            return;
        }
        try {
            await placeOne(place, pointer, git);
        } catch (error) {
            // Empty again, as it was before this: the rest of the checkout is of use without it.
            await rm(target, { recursive: true, force: true });
            await mkdir(target, { recursive: true });
            logger.warn({ err: error, id, repo }, "agents: a submodule could not be put into a conversation's checkout, its folder stays empty");
            return;
        }
    } else {
        const placed = await placedCommit(target);
        if (placed === undefined && !((await gitDirOf(target)) === join(target, ".git") && (await headSha(target, git)) === pointer)) {
            // The turn's own, standing where no commit of the branch records it yet.
            return;
        }
        await takeSent(place, pointer, git).catch((error: unknown) => {
            // Still in the store, for the next time.
            logger.warn({ err: error, id, repo }, "agents: what another machine left open in a submodule could not be put into the checkout");
        });
        // One a turn made is, once its branch records it, as good as put there: it follows the branch from here on.
        await followOne(place, pointer, placed, git);
    }
    await settleIn(place, git);
};

// The paths a checkout's submodules stand at, noted in its git dir: git leaves the folder of one behind when the line it
// moves onto has it no longer, and nothing else tells such a folder from a clone the turn made.
const STOOD_AT = "intentic-submodules";

/**
 * Takes a submodule its branch no longer has out of the checkout: only one the sandbox put there and nobody changed since. What git ignores
 * in it goes to the trash, where a checkout's does. Answers whether the folder is gone.
 */
export const takeAway = async ({ checkout, historyRoot, id, repo, logger }: Omit<SubmodulePlace, "main" | "workspaceRoot">, path: string, git: GitRunner): Promise<boolean> => {
    const target = join(checkout, path);
    if (!(await standsInside(checkout, path)) || (await gitDirOf(target)) === undefined) {
        return !(await pathExists(target));
    }
    const placed = await placedCommit(target);
    if (placed === undefined || (await headSha(target, git)) !== placed) {
        return false;
    }
    // Main's own branches came with it, and are among what its borrowed store has refs to.
    const own = await git(target, ["rev-list", "-n", "1", "--all", "--not", "--alternate-refs", "--remotes"]);
    if (own.stdout !== "" || (await git(target, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none"])).stdout !== "") {
        return false;
    }
    await keepLocalFiles({ worktree: target, main: join(target, ".git", "none"), historyRoot, id: id ?? "main", repo: `${repo}/${path}`, logger }, git);
    await rm(target, { recursive: true, force: true });
    await pruneEmptiedDirs(checkout, [path]);
    return true;
};

const settleGone = async (place: Place, pointers: ReadonlyMap<string, string>, declared: ReadonlyMap<string, string>, git: GitRunner): Promise<void> => {
    const gitDir = await gitDirOf(place.checkout);
    if (gitDir === undefined) {
        return;
    }
    const file = join(gitDir, STOOD_AT);
    const noted = ((await readFile(file, "utf8").catch(undefinedIfMissing)) ?? "").split("\0").filter((path) => path !== "");
    const stand: string[] = [];
    for (const path of new Set([...noted, ...pointers.keys()])) {
        const left = !pointers.has(path) && !declared.has(path);
        if (left ? !(await takeAway(place, path, git)) : (await placedCommit(join(place.checkout, path))) !== undefined) {
            stand.push(path);
        }
    }
    if (stand.join("\0") !== noted.join("\0")) {
        await writeFile(file, stand.join("\0"));
    }
};

const settleIn = async (place: Place, git: GitRunner): Promise<void> => {
    try {
        const pointers = await pointersOf(place.checkout, git);
        const names = await declaredNames(place.checkout, git);
        const cone = pointers.size === 0 ? undefined : await coneOf(place.checkout, git);
        await mapPool([...pointers], SUBMODULES_AT_ONCE, async ([path, pointer]) => {
            const main = inCone(cone, path) && (await standsInside(place.checkout, path)) ? await childOf(place.main, path, names.get(path) ?? "", git) : undefined;
            if (main !== undefined) {
                await settleOne(nested(place, path, main), pointer, git);
            }
        });
        await settleGone(place, pointers, names, git);
    } catch (error) {
        place.logger.warn({ err: error, id: place.id, repo: place.repo }, "agents: a checkout's submodules could not be read");
    }
};

/**
 * Puts each submodule main keeps into the checkout where its folder is empty, brings one put there before to the commit
 * the branch now records, and takes one away the branch no longer has. Never throws: one that cannot be had is logged and
 * its folder left empty.
 */
export const settleSubmodules = async (place: SubmodulePlace, git: GitRunner): Promise<void> => {
    // what a turn left there that cannot be read is said by the capture that needs it.
    await adoptSubmodules(place.checkout, git).catch(() => undefined);
    const known = await withMain(place);
    await (known === undefined ? undefined : settleIn(known, git));
};

/** Puts the submodule main keeps at `path` into an empty folder of the checkout, at `commit`; answers whether it stands there. */
export const placeSubmodule = async (place: Place, path: string, name: string, commit: string, git: GitRunner): Promise<boolean> => {
    const main = (await standsInside(place.checkout, path)) ? await childOf(place.main, path, name, git) : undefined;
    if (main === undefined) {
        return false;
    }
    await settleOne(nested(place, path, main), commit, git);
    return (await placedCommit(join(place.checkout, path))) === commit;
};

// The commits a branch or the stash names there and main's submodule does not have.
const branchesOnly = async ({ checkout, main: { store } }: Place, git: GitRunner): Promise<string[]> => {
    const { stdout } = await git(checkout, ["for-each-ref", "--format=%(objectname)", "refs/heads/", "refs/stash"]);
    const found: string[] = [];
    for (const sha of new Set(stdout.split("\n").filter((line) => line !== ""))) {
        if (!(await hasCommit(store, sha, git))) {
            found.push(sha);
        }
    }
    return found;
};

// One submodule's own work copied into main's: its commits, and what it was left at where that is no commit of the branch.
const keepInMain = async (place: Place, id: string, pointer: string | undefined, git: GitRunner): Promise<void> => {
    const { checkout, main, historyRoot, repo, logger } = place;
    const head = await headSha(checkout, git);
    if (head === undefined) {
        throw new Error(`${checkout} stands on no commit`);
    }
    const state = await openState(checkout, pointer, git);
    const moved = head === (await placedCommit(checkout)) ? [] : [head];
    await copyToMain(place, id, [...moved, ...(await branchesOnly(place, git))], git);
    if (state !== undefined) {
        await leaveState(place, id, state, git);
        // What it holds is nobody's local file.
        await git(checkout, ["read-tree", state]);
        logger.info({ id, repo, head, state }, "agents: what a conversation left in a submodule is kept in the main checkout's");
    }
    await keepLocalFiles({ worktree: checkout, main: main.dir, historyRoot, id, repo, logger }, git);
};

// A submodule moved into the trash whole, its git dir with it: one main's checkout has nowhere to keep the work of.
const setAsideWhole = async ({ checkout, historyRoot, repo, logger }: Omit<Place, "main">, id: string, git: GitRunner): Promise<void> => {
    const at = Date.now();
    const dest = join(historyRoot, "trash", `${encodeURIComponent(repo)}-${id}-local-files-${at}`);
    const gitDir = await gitDirOf(checkout);
    const kept = join(dest, "files");
    await moveFolder(checkout, kept);
    if (gitDir !== undefined && gitDir !== join(checkout, ".git")) {
        // Under the checkout's admin dir, which goes with the checkout.
        await rm(join(kept, ".git"), { force: true });
        await moveFolder(gitDir, join(kept, ".git"));
        await withoutWorktree(join(kept, ".git"), git);
    }
    await writeFile(join(dest, KEPT_MANIFEST), `${JSON.stringify({ conversation: id, repo, at, complete: true, paths: ["."] }, null, 2)}\n`);
    logger.warn({ id, repo, dest }, "agents: a submodule holding work of its own was moved to the trash before its checkout was removed");
};

const keepIn = async (place: Place, id: string, git: GitRunner): Promise<void> => {
    const pointers = await pointersOf(place.checkout, git);
    for (const { path, checkout, main } of await standingSubmodules(place, git)) {
        const repo = `${place.repo}/${path}`;
        if (main === undefined) {
            await ((await holdsOwnWork(checkout, git)) ? setAsideWhole({ ...place, checkout, repo }, id, git) : undefined);
            continue;
        }
        const each = nested(place, path, main);
        try {
            // Its place before those of the submodules inside it, whose work goes first while it still stands.
            await makeStore(place.main, main, { like: checkout, from: checkout }, git);
            await keepIn(each, id, git);
            await keepInMain(each, id, pointers.get(path), git);
        } catch (error) {
            place.logger.warn({ err: error, id, repo }, "agents: a submodule's work could not be copied to the main checkout's, it is moved to the trash whole");
            await setAsideWhole(each, id, git);
        }
    }
};

/**
 * Keeps what a conversation's submodules hold and nothing else does, before its checkout is removed: where main keeps the
 * submodule, or in the trash where there can be no such place. Throws if neither can be done, so nothing is removed.
 */
export const keepSubmodules = async (place: SubmodulePlace, git: GitRunner): Promise<void> => {
    const known = await withMain(place);
    if (known !== undefined && known.id !== undefined && (await gitDirOf(place.checkout)) !== undefined) {
        await keepIn(known, known.id, git);
    }
};
