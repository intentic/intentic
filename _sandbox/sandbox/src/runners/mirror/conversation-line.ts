import { errorMessage } from "@intentic/base/errors";
import { withConversationTrailer } from "../../git-identity.js";
import { commitWorktreeRemainder } from "../../git/remote/root-repo.js";
import { opt } from "../../opt.js";
import type { RunnerIdentity } from "../runner-identity.js";
import {
    deliveredRef,
    git,
    isAncestor,
    mergeBase,
    PARENT_MAIN_REF,
    rescuePrefix,
    revParse,
    RUNNER_COMMITTER,
    type RunnerSyncDeps,
    type SyncSay,
} from "./mirror-git.js";

/* A CONVERSATION'S OWN BRANCH AND CHECKOUT ON A RUNNER, which hold work the parent may not have yet: unlike the mirror's
   main lines around them (mirror-tree.ts), nothing here is reset before the parent has it. */

/** One conversation's line in one repo, as its pull found it: commits, which another conversation's pull cannot move. */
export interface LineAt {
    readonly repo: string;
    readonly gitDir: string;
    readonly branch: string;
    readonly conversationId: string;
    // Where its own branch is here, what the parent last had of it, and where the parent has it now; the first two are
    // empty where there is none yet.
    readonly tip: string;
    readonly delivered: string;
    readonly parentTip: string;
}

// Edits to tracked files, staged or not: what a reset would throw away. A nested repository's own state is no edit of
// this one's: the root repo's submodule entry trails the repository it names, and each is synced as itself.
const trackedChanges = async (identity: RunnerIdentity, cwd: string): Promise<boolean> =>
    (await git(identity, cwd, ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=all"])) !== "";

// How many files differ between two commits, for a line a person reads; 0 when either is absent.
const filesBetween = async (identity: RunnerIdentity, cwd: string, from: string, to: string): Promise<number> => {
    if (from === "" || to === "") {
        return 0;
    }
    const names = await git(identity, cwd, ["diff", "--name-only", "--no-renames", from, to]);
    return names.split("\n").filter((line) => line !== "").length;
};

// Whether the index is the checked-out commit's, submodule entries too, which trackedChanges leaves out.
const nothingStaged = (identity: RunnerIdentity, cwd: string): Promise<boolean> =>
    git(identity, cwd, ["diff", "--cached", "--quiet"]).then(
        () => true,
        // the answer when it differs, and the safe one when git cannot say: the reset is then made.
        () => false,
    );

// Replays the commits after `base` onto the parent's branch, in the checkout; false, with the checkout as it was, when
// they do not apply cleanly.
const replayOntoParent = async (identity: RunnerIdentity, checkout: string, parentTip: string, base: string): Promise<boolean> => {
    try {
        await git(identity, checkout, [...RUNNER_COMMITTER, "rebase", "--no-autostash", "--onto", parentTip, base]);
        return true;
    } catch {
        // a conflict is an answer here: the branch stays as it was, and the caller says so.
        // An abort with no rebase under way (one that refused to start) has nothing to undo.
        // that refusal is the same answer.
        await git(identity, checkout, ["rebase", "--abort"]).catch(() => undefined);
        return false;
    }
};

// What a turn left uncommitted in its checkout (staged, unstaged, untracked), committed onto its branch before the push,
// as a clean turn's land would, whatever the turn's outcome. A push used to carry the branch's tip alone and only a land
// committed leftovers, which a failed or stopped turn never reaches; the next pull then moved the edits to a rescue ref
// on the runner and reset, and the resumed session went on without them.
export const commitLeftovers = async (deps: RunnerSyncDeps, repo: string, conversationId: string, say: SyncSay): Promise<void> => {
    if (!(await deps.worktrees.attached(conversationId, repo))) {
        return;
    }
    const message = withConversationTrailer(`Agent: ${deps.titleOf?.(conversationId) ?? conversationId}`, conversationId);
    try {
        if (await commitWorktreeRemainder(repo, deps.worktrees.worktreeDir(conversationId, repo), message, deps.workspaceRoot)) {
            say(`${repo}: committed what the turn left uncommitted`);
        }
    } catch (error) {
        // Thrown for a push: a branch commit alone is not delivery, since the uncommitted edits would remain only on the
        // runner, and neither a turn nor Move here may say they came home.
        say(`${repo}: what the turn left uncommitted could not be committed (${errorMessage(error)})`);
        throw error;
    }
};

/* WHAT A PULL DOES WITH THE CONVERSATION'S OWN CHECKOUT. Work the parent never received (edits to tracked files, commits
   it never got) is never reset away. It is committed, as a push would, and replayed onto the parent's branch, which may
   have moved while the conversation waited (a rebase onto a newer main line); where it does not replay cleanly, the
   runner's own branch stays as it was, and the next push brings it home, the parent's branch set aside. Anything else
   (nothing undelivered) takes the parent's branch as before.
   Until 2026-11-24 a pull moved such work to a rescue ref on the runner and reset. On a runner whose push did not yet
   commit a failed turn's leftovers, ginger-v2nz lost its edits to 176 files that way twice, once per resume: only its
   18 new files, untracked and so untouched by the reset, reached the parent, and the snapshot stayed on the runner. */
const settleCheckout = async (deps: RunnerSyncDeps, identity: RunnerIdentity, at: LineAt, checkout: string, say: SyncSay): Promise<void> => {
    const { repo, conversationId, delivered, parentTip } = at;
    const tip = await revParse(identity, checkout, "HEAD");
    const dirty = tip !== "" && (await trackedChanges(identity, checkout));
    if (tip === "" || (!dirty && ((await isAncestor(identity, checkout, tip, parentTip)) || (await isAncestor(identity, checkout, tip, delivered))))) {
        // Where the parent's branch is already, as in most repos of most turns.
        if (tip !== parentTip || !(await nothingStaged(identity, checkout))) {
            await git(identity, checkout, ["reset", "--hard", parentTip]);
        }
        return;
    }
    if (dirty) {
        // edits that cannot be committed are kept as they are below; failing the pull would end every later turn here.
        await commitLeftovers(deps, repo, conversationId, say).catch(() => undefined);
    }
    const work = await revParse(identity, checkout, "HEAD");
    // The commits the parent never received start after what it last had, when that is under them, and only then are
    // they replayed. A branch the runner rewound under it says nothing of which commits the parent has (it may hold
    // them rebased), so it is counted from where the two lines meet and kept as it is.
    const fromDelivered = await isAncestor(identity, checkout, delivered, work);
    const base = fromDelivered ? delivered : await mergeBase(identity, checkout, work, parentTip);
    const files = await filesBetween(identity, checkout, base, work);
    const kept = (why: string): void =>
        say(`${repo}: kept ${files} changed files the parent never received as they are in the checkout (${why}); the next push brings them home`, {
            kind: "kept",
            repo,
            sha: work,
            files,
            parentTip,
        });
    if (await trackedChanges(identity, checkout)) {
        kept("they could not be committed");
        return;
    }
    if (await isAncestor(identity, checkout, parentTip, work)) {
        say(`${repo}: carried ${files} changed files the parent never received into this turn`, { kind: "carried", repo, sha: work, files });
        return;
    }
    if (fromDelivered && (await replayOntoParent(identity, checkout, parentTip, delivered))) {
        const replayed = await revParse(identity, checkout, "HEAD");
        say(`${repo}: carried ${files} changed files the parent never received into this turn, onto the parent's branch`, {
            kind: "carried",
            repo,
            sha: replayed,
            files,
        });
        return;
    }
    kept("the parent's branch moved in a way they do not replay onto");
};

// The same for a conversation's branch with no checkout here: commits the parent never received keep the branch where
// it is; otherwise it moves onto the parent's.
const settleBranch = async (identity: RunnerIdentity, at: LineAt, say: SyncSay): Promise<void> => {
    const { repo, gitDir, branch, tip, delivered, parentTip } = at;
    if (tip === parentTip) {
        return;
    }
    if (tip === "" || (await isAncestor(identity, gitDir, tip, parentTip)) || (await isAncestor(identity, gitDir, tip, delivered))) {
        await git(identity, gitDir, ["branch", "-f", branch, parentTip]);
        return;
    }
    const files = await filesBetween(identity, gitDir, await mergeBase(identity, gitDir, tip, parentTip), tip);
    say(`${repo}: kept ${branch}, which holds commits the parent never received; the next push brings them home`, {
        kind: "kept",
        repo,
        sha: tip,
        files,
        parentTip,
    });
};

/**
 * Brings the conversation's line in one repo level with the parent's branch, its undelivered work kept. Writes only a ref
 * that moves: each one is a disk flush, which a busy disk makes a second of (31 s went into 22 of them on 2026-12-27).
 */
export const settleLine = async (deps: RunnerSyncDeps, identity: RunnerIdentity, at: LineAt, say: SyncSay): Promise<void> => {
    const { repo, gitDir, conversationId, delivered, parentTip } = at;
    const noteDelivered = async (): Promise<void> => {
        if (delivered !== parentTip) {
            await git(identity, gitDir, ["update-ref", deliveredRef(conversationId), parentTip]);
        }
    };
    if (await deps.worktrees.attached(conversationId, repo)) {
        await settleCheckout(deps, identity, at, deps.worktrees.worktreeDir(conversationId, repo), say);
        await noteDelivered();
        return;
    }
    if (at.tip === "") {
        // A branch that is new here stands on nothing the parent lacks, so neither write waits for the other.
        await Promise.all([settleBranch(identity, at, say), noteDelivered()]);
        return;
    }
    await settleBranch(identity, at, say);
    await noteDelivered();
};

// Sends home every snapshot an earlier build set aside for this conversation (rescuePrefix), to the same name in the
// parent's git dir, and drops it here once it is there. A failed send keeps it for the next sync.
export const sendRescuesHome = async (
    identity: RunnerIdentity,
    cwd: string,
    url: string,
    repo: string,
    conversationId: string,
    say: SyncSay,
): Promise<void> => {
    const listed = await git(identity, cwd, ["for-each-ref", "--format=%(refname) %(objectname)", rescuePrefix(conversationId)]);
    for (const row of listed.split("\n").filter((line) => line !== "")) {
        const [ref = "", sha = ""] = row.split(" ");
        // What it was taken over: where it meets the main line the parent last sent, else its own first parent.
        const base = (await mergeBase(identity, cwd, sha, PARENT_MAIN_REF)) || (await revParse(identity, cwd, `${sha}^1`));
        const files = await filesBetween(identity, cwd, base, sha);
        try {
            await git(identity, cwd, ["push", "--no-verify", url, `+${ref}:${ref}`]);
        } catch (error) {
            say(`${repo}: work set aside here earlier could not be sent home (${errorMessage(error)}); the next sync tries again`);
            continue;
        }
        await git(identity, cwd, ["update-ref", "-d", ref]);
        const at = Number(ref.slice(rescuePrefix(conversationId).length));
        say(`${repo}: sent home ${files} changed files an earlier build of this runner set aside`, {
            kind: "rescue",
            repo,
            sha,
            files,
            ref,
            ...opt("base", base === "" ? undefined : base),
            ...opt("at", Number.isFinite(at) && at > 0 ? at : undefined),
        });
    }
};
