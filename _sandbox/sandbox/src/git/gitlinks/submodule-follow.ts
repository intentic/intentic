import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { CommitSigner } from "../../git-identity.js";
import { identity } from "../git.js";
import { operationInProgress } from "../ops/operation.js";
import { submodulePaths } from "./gitlinks.js";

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

// The commit a gitlink at `path` holds in HEAD's tree (`ls-tree`: "160000 commit <sha>\t<path>") or at stage 0 of the
// index (`ls-files -s`: "160000 <sha> 0\t<path>"); undefined when that side holds no gitlink there.
const pointerIn = async (dir: string, path: string, side: "HEAD" | "index", git: GitRunner): Promise<string | undefined> => {
    const { stdout } = await git(dir, side === "HEAD" ? ["ls-tree", "-z", "HEAD", "--", path] : ["ls-files", "--stage", "-z", "--", path]);
    for (const entry of stdout.split("\0")) {
        const tab = entry.indexOf("\t");
        if (tab === -1 || entry.slice(tab + 1) !== path || !entry.startsWith("160000 ")) {
            continue;
        }
        const [, second, third] = entry.slice(0, tab).split(" ");
        return side === "HEAD" ? third : third === "0" ? second : undefined;
    }
    return undefined;
};

// A revision's full commit name, or undefined where it names none (`HEAD^` of a root commit).
const commitOf = async (dir: string, revision: string, git: GitRunner): Promise<string | undefined> => {
    try {
        const sha = (await git(dir, ["rev-parse", "-q", "--verify", `${revision}^{commit}`])).stdout.trim();
        return sha === "" ? undefined : sha;
    } catch {
        // allow(silent-catch): `--verify -q` exits 1 exactly when the revision names no commit, which is the answer.
        return undefined;
    }
};

// Whether HEAD names a branch; a detached parent's commit would belong to no line.
const onBranch = async (dir: string, git: GitRunner): Promise<boolean> => {
    try {
        await git(dir, ["symbolic-ref", "-q", "HEAD"]);
        return true;
    } catch {
        // allow(silent-catch): `symbolic-ref -q` exits 1 exactly when HEAD is detached, which is the answer.
        return false;
    }
};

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
    const [head, previous] = await Promise.all([commitOf(inner, "HEAD", git), commitOf(inner, "HEAD^", git)]);
    if (head === undefined || previous === undefined) {
        return undefined;
    }
    const [recorded, staged, branched, operation] = await Promise.all([
        pointerIn(parentDir, path, "HEAD", git),
        pointerIn(parentDir, path, "index", git),
        onBranch(parentDir, git),
        operationInProgress(parentDir),
    ]);
    if (recorded !== previous || staged !== previous || !branched || operation !== undefined) {
        return undefined;
    }
    const message = (await git(inner, ["log", "-1", "--format=%B", head])).stdout.trim();
    const entry = `160000,${head},${path}`;
    await git(parentDir, ["update-index", "--cacheinfo", entry]);
    const scratch = await mkdtemp(join(tmpdir(), "intentic-submodule-follow-"));
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    try {
        await git(parentDir, ["read-tree", "HEAD"], env);
        await git(parentDir, ["update-index", "--cacheinfo", entry], env);
        await git(parentDir, [...identity(signer), "commit", "-q", "--no-verify", "-m", message], env);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
    return head;
};
