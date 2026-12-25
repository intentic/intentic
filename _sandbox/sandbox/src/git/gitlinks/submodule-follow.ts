import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { CommitSigner } from "../../git-identity.js";
import { identity, withPrivateIndex } from "../git.js";
import { operationInProgress } from "../ops/operation.js";
import { GITLINK_MODE, submodulePaths } from "./gitlinks.js";

// A PARENT'S POINTER TO A SUBMODULE, MOVED WITH THE COMMIT MADE IN IT. Git records a submodule as a pointer to one of its
// commits, so every commit made inside it leaves the parent one commit behind: the parent then lists the submodule as
// "new commits" until a second commit of its own records the move. The Changes panel commits one repository at a time,
// so each commit in a submodule took that second commit by hand, of a row nobody had chosen (shinobi-society, 2026-12:
// an integra commit, then "fix: integra" in root five seconds later, every time). This makes the second commit itself,
// under the submodule commit's own message.
//
// The pointer moves only if it was following the submodule's checkout: the parent's HEAD and index both record the
// commit the new one was made on (its first parent). A pointer pinned anywhere else is the owner's choice and stays, as
// does one in a parent halted mid-merge, rebase or pick, or on no branch. The commit is path-limited through a private
// index, so whatever the parent has staged stays staged and out of it. The parent's own index moves first: if git then
// refuses the commit, the pointer is left staged, one press from recorded. No hook runs; the commit only moves a
// pointer, under a message the submodule's commit already took.

// The object a revision names, or undefined where it names none (`HEAD^` of a root commit, a path not in the tree).
const objectAt = async (dir: string, revision: string, git: GitRunner): Promise<string | undefined> =>
    git(dir, ["rev-parse", "-q", "--verify", revision]).then(
        ({ stdout }) => stdout.trim(),
        () => undefined,
    );

// Records the submodule at `path` (relative to `parentDir`, as .gitmodules declares it) at its checked-out commit, in a
// commit of the parent's own, when its pointer was following that checkout up to the commit just made there. Returns the
// commit the parent now points at, or undefined when the pointer stays where it was.
export const followSubmoduleCommit = async (parentDir: string, path: string, signer: CommitSigner, git: GitRunner = defaultGit): Promise<string | undefined> => {
    // allow(silent-catch): a .gitmodules git cannot parse declares nothing this move could rely on.
    const declared = await submodulePaths(parentDir, git).catch(() => new Set<string>());
    if (!declared.has(path)) {
        return undefined;
    }
    const inner = join(parentDir, path);
    // `HEAD:<path>` and `:<path>` name the commit a gitlink points at, in HEAD's tree and in the index. `symbolic-ref` fails
    // on a detached HEAD, whose commit would belong to no line.
    const [head, previous, recorded, staged, branched, operation] = await Promise.all([
        objectAt(inner, "HEAD", git),
        objectAt(inner, "HEAD^", git),
        objectAt(parentDir, `HEAD:${path}`, git),
        objectAt(parentDir, `:${path}`, git),
        git(parentDir, ["symbolic-ref", "-q", "HEAD"]).then(
            () => true,
            () => false,
        ),
        operationInProgress(parentDir),
    ]);
    if (head === undefined || previous === undefined || recorded !== previous || staged !== previous || !branched || operation !== undefined) {
        return undefined;
    }
    const message = (await git(inner, ["log", "-1", "--format=%B", head])).stdout.trim();
    const entry = `${GITLINK_MODE},${head},${path}`;
    await git(parentDir, ["update-index", "--cacheinfo", entry]);
    await withPrivateIndex(async (env) => {
        await git(parentDir, ["read-tree", "HEAD"], env);
        await git(parentDir, ["update-index", "--cacheinfo", entry], env);
        await git(parentDir, [...identity(signer), "commit", "-q", "--no-verify", "-m", message], env);
    });
    return head;
};
