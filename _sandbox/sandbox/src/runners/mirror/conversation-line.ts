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
    PARENT_TURN_REF,
    revParse,
    RUNNER_COMMITTER,
    type RunnerSyncDeps,
    type SyncSay,
} from "./mirror-git.js";

/* A CONVERSATION'S OWN BRANCH AND CHECKOUT ON A RUNNER, which hold work the parent may not have yet: unlike the mirror's
   main lines around them (mirror-tree.ts), nothing here is reset before the parent has it. */

// Where a build before `sync-keeps-work` set a conversation's work aside before a reset (`<prefix><ms>`). Nothing makes
// these any more; each one found is sent home to the same name in the parent's git dir and dropped here.
const rescuePrefix = (conversationId: string): string => `refs/runner-rescue/${conversationId}/`;

const contains = async (identity: RunnerIdentity, cwd: string, tip: string, ref: string): Promise<boolean> =>
    await isAncestor(identity, cwd, tip, await revParse(identity, cwd, ref));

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

// Replays the commits after `base` onto the parent's branch, in the checkout; false, with the checkout as it was, when
// they do not apply cleanly.
const replayOntoParent = async (identity: RunnerIdentity, checkout: string, base: string): Promise<boolean> => {
    try {
        await git(identity, checkout, [...RUNNER_COMMITTER, "rebase", "--no-autostash", "--onto", PARENT_TURN_REF, base]);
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
const settleCheckout = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    at: { readonly repo: string; readonly checkout: string; readonly conversationId: string },
    say: SyncSay,
): Promise<void> => {
    const { repo, checkout, conversationId } = at;
    const tip = await revParse(identity, checkout, "HEAD");
    const delivered = await revParse(identity, checkout, deliveredRef(conversationId));
    const dirty = tip !== "" && (await trackedChanges(identity, checkout));
    if (
        tip === "" ||
        (!dirty &&
            ((await contains(identity, checkout, tip, PARENT_TURN_REF)) || (await contains(identity, checkout, tip, deliveredRef(conversationId)))))
    ) {
        await git(identity, checkout, ["reset", "--hard", PARENT_TURN_REF]);
        return;
    }
    if (dirty) {
        // edits that cannot be committed are kept as they are below; failing the pull would end every later turn here.
        await commitLeftovers(deps, repo, conversationId, say).catch(() => undefined);
    }
    const work = await revParse(identity, checkout, "HEAD");
    const parentTip = await revParse(identity, checkout, PARENT_TURN_REF);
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
            ...opt("parentTip", parentTip === "" ? undefined : parentTip),
        });
    if (await trackedChanges(identity, checkout)) {
        kept("they could not be committed");
        return;
    }
    if (await isAncestor(identity, checkout, parentTip, work)) {
        say(`${repo}: carried ${files} changed files the parent never received into this turn`, { kind: "carried", repo, sha: work, files });
        return;
    }
    if (fromDelivered && (await replayOntoParent(identity, checkout, delivered))) {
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
const settleBranch = async (
    identity: RunnerIdentity,
    at: { readonly repo: string; readonly cwd: string; readonly branch: string; readonly conversationId: string },
    say: SyncSay,
): Promise<void> => {
    const { repo, cwd, branch, conversationId } = at;
    const tip = await revParse(identity, cwd, `refs/heads/${branch}`);
    if (tip === "" || (await contains(identity, cwd, tip, PARENT_TURN_REF)) || (await contains(identity, cwd, tip, deliveredRef(conversationId)))) {
        await git(identity, cwd, ["branch", "-f", branch, PARENT_TURN_REF]);
        return;
    }
    const parentTip = await revParse(identity, cwd, PARENT_TURN_REF);
    const files = await filesBetween(identity, cwd, await mergeBase(identity, cwd, tip, parentTip), tip);
    say(`${repo}: kept ${branch}, which holds commits the parent never received; the next push brings them home`, {
        kind: "kept",
        repo,
        sha: tip,
        files,
        ...opt("parentTip", parentTip === "" ? undefined : parentTip),
    });
};

/** Brings the conversation's line in one repo level with the parent's branch as last fetched, its undelivered work kept. */
export const settleLine = async (
    deps: RunnerSyncDeps,
    identity: RunnerIdentity,
    at: { readonly repo: string; readonly dir: string; readonly branch: string; readonly conversationId: string },
    say: SyncSay,
): Promise<void> => {
    const { repo, dir, branch, conversationId } = at;
    if (await deps.worktrees.attached(conversationId, repo)) {
        await settleCheckout(deps, identity, { repo, checkout: deps.worktrees.worktreeDir(conversationId, repo), conversationId }, say);
    } else {
        await settleBranch(identity, { repo, cwd: dir, branch, conversationId }, say);
    }
    await git(identity, dir, ["update-ref", deliveredRef(conversationId), PARENT_TURN_REF]);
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
