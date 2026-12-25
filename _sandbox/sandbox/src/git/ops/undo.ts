import { defaultGit, type GitRunner } from "@intentic/base/git";
import { operationInProgress } from "./operation.js";

// Moves a branch back to its reflog's previous position (git has no native undo). Complements Checkpoints (which
// restores the worktree, not the branch); reads the branch's own reflog, not HEAD's, which conflates checkouts across
// branches.

// What the last reflog entry was; `other` means unrecognised but still undoable, since the reflog knows the position
// regardless.
type UndoKind = "commit" | "amend" | "merge" | "rebase" | "cherry-pick" | "revert" | "reset" | "pull" | "other";

export interface UndoableAction {
    readonly kind: UndoKind;
    // The reflog's own subject line ("commit: fix the parser"), what the button names, in git's words.
    readonly description: string;
    readonly branch: string;
    // Where the branch is now, and where undoing returns it to.
    readonly sha: string;
    readonly previousSha: string;
    // Whether the action touched the worktree too, so undoing it needs a hard reset, not a soft one.
    readonly changesWorkingTree: boolean;
}

// The reflog subject's first words, most specific first: `commit (amend)` before the bare `commit`. A branch-creation
// entry has no earlier position, so it is nothing to undo, not `other`.
const KINDS: readonly (readonly [prefix: string, kind: UndoKind | undefined])[] = [
    ["branch:", undefined],
    ["clone:", undefined],
    ["checkout:", undefined],
    ["commit (amend)", "amend"],
    ["commit (merge)", "merge"],
    ["commit (cherry-pick)", "cherry-pick"],
    ["commit", "commit"],
    ["pull --rebase", "rebase"],
    ["revert", "revert"],
    ["merge", "merge"],
    ["rebase", "rebase"],
    ["pull", "pull"],
    ["reset", "reset"],
    ["cherry-pick", "cherry-pick"],
    ["", "other"],
];

// US (\x1f) between fields: a reflog subject is free text and could contain any printable separator.
const SEP = "\x1f";

export const undoableAction = async (dir: string, git: GitRunner = defaultGit): Promise<UndoableAction | undefined> => {
    // A halted merge/rebase/cherry-pick ends by aborting, not by moving the branch; offering both would be two
    // recoveries for one state.
    if ((await operationInProgress(dir)) !== undefined) {
        return undefined;
    }
    // A detached HEAD has no branch reflog to walk back through, and nothing a reset could usefully move.
    const branch = (await git(dir, ["branch", "--show-current"]).catch(() => ({ stdout: "" }))).stdout.trim();
    if (branch === "") {
        return undefined;
    }

    const output = await git(dir, ["reflog", "show", `--format=%H${SEP}%gs`, "-n", "2", `refs/heads/${branch}`]).catch(() => undefined);
    if (output === undefined) {
        return undefined;
    }
    // Each entry is the position moved TO, so the entry before current is the one to return to; a single entry means
    // the branch has never moved.
    const [current = "", previous = ""] = output.stdout.split("\n");
    const [sha = "", description = ""] = current.split(SEP);
    const [previousSha = ""] = previous.split(SEP);
    if (sha === "" || previousSha === "" || description === "" || sha === previousSha) {
        return undefined;
    }

    const kind = KINDS.find(([prefix]) => description.startsWith(prefix))?.[1];
    if (kind === undefined) {
        return undefined;
    }
    return { kind, description, branch, sha, previousSha, changesWorkingTree: kind !== "commit" && kind !== "amend" };
};

// Refused if `expectedPreviousSha` no longer matches (a stale view from another browser or an agent's land) rather than
// landing blind; re-read, not trusted. Soft moves only the branch; hard also returns the tree.
export const undoLastAction = async (
    dir: string,
    expectedPreviousSha: string,
    discardChanges: boolean,
    git: GitRunner = defaultGit,
): Promise<{ ok: true; action: UndoableAction } | { ok: false; reason: string }> => {
    const action = await undoableAction(dir, git);
    if (action === undefined) {
        return { ok: false, reason: "nothing to undo" };
    }
    if (action.previousSha !== expectedPreviousSha) {
        return { ok: false, reason: "the repository moved since this undo was prepared" };
    }
    await git(dir, ["reset", discardChanges ? "--hard" : "--soft", action.previousSha]);
    return { ok: true, action };
};
