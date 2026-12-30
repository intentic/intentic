import { undefinedIfMissing } from "@intentic/base/errors";
import { copyIndex, type GitRunner, indexPathOf } from "@intentic/base/git";
import { submoduleWithin } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { headSha } from "../changes/changes.js";
import { stageAll } from "../changes/changes-index.js";
import { scratchOf } from "../changes/scratch.js";
import { identity, withPrivateIndex } from "../git.js";
import { placedCommit, toldState } from "./placed-submodule.js";
import { isStore, type MainSide } from "./submodule-place.js";
import { type CheckoutPair, pointersOf, standingSubmodules } from "./submodule-store.js";

// WHAT A SUBMODULE'S CHECKOUT HOLDS, AS ONE COMMIT: its files as they stand, whether or not a commit took them, on top of the
// commit it stands on. No branch gets it, so it lands nowhere. It is how open edits outlive the checkout they were made in and
// follow a conversation to another machine. The same state is the same commit everywhere: told apart by its sha alone.

const DATED = { GIT_AUTHOR_DATE: "@0 +0000", GIT_COMMITTER_DATE: "@0 +0000" };

const treeOf = async (dir: string, commit: string, git: GitRunner): Promise<string> => (await git(dir, ["rev-parse", `${commit}^{tree}`])).stdout.trim();

// Runs `task` with a git that stages into a copy of the checkout's index: what is staged there stays as it is.
const besideIndex = (dir: string, git: GitRunner, task: (git: GitRunner) => Promise<string>): Promise<string> =>
    withPrivateIndex(async (index) => {
        await copyIndex(await indexPathOf(git, dir), index.GIT_INDEX_FILE).catch(undefinedIfMissing);
        return task((at, args, env) => git(at, args, { ...env, ...index }));
    });

// Everything there staged and written as the state. Scratch is left out, as every save leaves it (scratch.ts).
const written = async (dir: string, git: GitRunner): Promise<string> => {
    const head = await headSha(dir, git);
    if (head === undefined) {
        throw new Error(`${dir} stands on no commit`);
    }
    await stageAll(dir, await scratchOf(dir, { root: false, container: false }, git), git).catch((error: unknown) => {
        // As every capture reads it: 1 is a path that could not be staged, the others were.
        if ((error as { code?: unknown }).code !== 1) {
            throw error;
        }
    });
    const tree = (await git(dir, ["write-tree"])).stdout.trim();
    return (await git(dir, [...identity(AGENT_GIT_AUTHOR), "commit-tree", tree, "-p", head, "-m", "Open edits of a conversation in a submodule"], DATED)).stdout.trim();
};

/** The state of the submodule at `dir`. */
const stateOf = (dir: string, git: GitRunner): Promise<string> => besideIndex(dir, git, (beside) => written(dir, beside));

/** The same where there is work in it no commit of the branch holds: undefined where it stands as `pointer` records it, or as it was put there. */
export const openState = async (dir: string, pointer: string | undefined, git: GitRunner): Promise<string | undefined> => {
    const head = await headSha(dir, git);
    const settled = head !== undefined && (head === pointer || head === (await placedCommit(dir)));
    if (settled && (await git(dir, ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty"])).stdout === "") {
        return undefined;
    }
    const state = await stateOf(dir, git);
    return settled && (await treeOf(dir, state, git)) === (await treeOf(dir, head, git)) ? undefined : state;
};

/**
 * Makes the checkout at `dir` hold `state`, which its repository has. `before` is handed what it held until then, and
 * nothing is written until it is done. What git ignores there stays.
 */
export const takeState = async (dir: string, state: string, before: (held: string) => Promise<void>, git: GitRunner): Promise<void> => {
    await besideIndex(dir, git, async (beside) => {
        const held = await written(dir, beside);
        if (held !== state) {
            await before(held);
            // Over the index that has all of it staged, so a file only the state before had goes too.
            await beside(dir, ["read-tree", "-u", "--reset", state]);
            await git(dir, ["update-ref", "--no-deref", "HEAD", `${state}^`]);
            await git(dir, ["reset", "-q"]);
        }
        return held;
    });
};

/** One submodule of a conversation's checkout, as another machine is told of it. */
export interface ToldSubmodule {
    // The names it goes under, the way a runner asks for it (submoduleWithin).
    readonly name: string;
    readonly checkout: string;
    readonly main: MainSide;
    readonly state: string;
    // What the other machine was last told, or told us.
    readonly told: string | undefined;
}

/** The submodules of a checkout with open work in them, those inside them too, and the ones that had some when it was last told. */
export const statesToTell = async (pair: CheckoutPair, git: GitRunner, outer = ""): Promise<ToldSubmodule[]> => {
    const pointers = await pointersOf(pair.checkout, git);
    const found: ToldSubmodule[] = [];
    for (const { checkout, path, name, main } of await standingSubmodules(pair, git)) {
        if (main === undefined || !(await isStore(main.store))) {
            continue;
        }
        const told = await toldState(checkout);
        const state = (await openState(checkout, pointers.get(path), git)) ?? (told === undefined ? undefined : await stateOf(checkout, git));
        const within = submoduleWithin(outer, name);
        if (state !== undefined) {
            found.push({ name: within, checkout, main, state, told });
        }
        found.push(...(await statesToTell({ checkout, main }, git, within)));
    }
    return found;
};
