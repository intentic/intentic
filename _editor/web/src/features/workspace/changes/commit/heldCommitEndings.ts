import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { t } from "@intentic/ui/i18n";
import { watch } from "vue";
import { workspaceView } from "../../../../app/workspaceScope";
import { useAuth } from "../../../../client/auth/useAuth";
import type { useNotifications } from "../../../../workbench/notifications/notifications";
import { boxIsYours, commitMessage, nameCommitAfter, namedAfter } from "./commitMessage";
import { fileFailure, COMMIT_SCOPE } from "../../../../models/changes/actionRuns";
import { commitFix } from "../../../../models/changes/gitFixes";
import { commitEndedIn } from "../../../../models/changes/indexMoves";
import { noteCommitted } from "../../../../models/changes/justCommitted";
import { type AskedCommit, commitEnded, dropHeldCommit, heldCommitsOffered, pressedIn, scopeOf, useHeldCommits, withdrawAsked } from "./heldCommits";

// HOW A COMMIT THE SANDBOX HELD ENDED, SAID IN THIS WINDOW (heldCommits.ts). The sandbox commits whoever is looking and
// keeps the ending until somebody hears it, so a window that connects later still says it. Said once per window, and
// only to the person who pressed: a commit leaves the box and the chip as the panel's own commit leaves them; one that
// ended without a commit says why on the panel's line, or as a receipt away from it, and is then put away so the next
// window does not say it again. A commit is left in the list for every window of this reader to clear its own box by.
//
// One this window watched end is over in its review at once, whoever pressed it (indexMoves.ts commitEndedIn), and a
// commit the reader queued is said where they are: on the press, or as a receipt once they have walked away from it.
//
// It also takes back what only this window knows the reader took back since the press: text typed into the box makes
// the message theirs, and a chip moved off the conversation is another commit.

export interface EndingTools {
    /** A refusal: on the panel's line when one is open, else as a receipt. */
    readonly refuse: (reason: string) => void;
    readonly report: ReturnType<typeof useNotifications>[`report`];
    readonly say: ReturnType<typeof useNotifications>[`say`];
    /** Whether a Changes panel is open to say it on its line. */
    readonly panelOpen: () => boolean;
    /** The drafting ended with no message: said on the panel's line only, since the drafting receipt already said it. */
    readonly noMessage: (reason: string) => void;
}

// Git refused it: filed where the panel's own commit files one, message still in the box and a fix to ask for, and a
// receipt besides where no panel over that copy is open to draw it.
const tellFailed = (commit: QueuedCommit, tools: EndingTools): void => {
    const view = scopeOf(commit.view);
    const action = t(`workspace.useChanges.commitFailed`);
    const detail = commit.reason ?? t(`workspace.useChanges.gitGaveNoReason`);
    const [repo, ...others] = commit.repos;
    const fix =
        repo === undefined || others.length > 0
            ? undefined
            : commitFix({ repo, title: t(`workspace.reviewPanel.in`, { action, repo }), reason: detail, message: commitMessage.value });
    void fileFailure(view, COMMIT_SCOPE, { action, detail, fix });
    if (!tools.panelOpen() || !pressedIn(commit, workspaceView.value)) {
        tools.report({ tone: `problem`, title: action, detail });
    }
};

// What one ended commit leaves behind in this window; `watched` is whether it stood in this one before it ended.
const tell = (commit: QueuedCommit, watched: boolean, tools: EndingTools): void => {
    switch (commit.state) {
        case `committed`:
            // Only the message it committed: text typed into the box since is the next commit's.
            if (commit.message !== undefined && commitMessage.value === commit.message) {
                commitMessage.value = ``;
            }
            // Ends the naming ask with the commit that fulfilled it, as the panel's own commit does.
            if (namedAfter.value === commit.origin) {
                nameCommitAfter(undefined);
            }
            if (watched) {
                noteCommitted(scopeOf(commit.view));
                if (!tools.panelOpen()) {
                    tools.say(t(`workspace.reviewPanel.committedAway`, { subject: commit.message?.split(`\n`)[0] ?? `` }));
                }
            }
            return;
        case `withdrawn`:
            if (commit.why === `not-landed`) {
                tools.refuse(t(`workspace.reviewPanel.notLanded`));
            } else if (commit.why === `unwritten` && tools.panelOpen()) {
                tools.noMessage(t(`workspace.reviewPanel.noMessageWritten`));
            }
            break;
        case `refused`:
            tools.refuse(commit.why === `conflicts` ? t(`workspace.reviewPanel.blockedByConflicts`) : t(`workspace.reviewPanel.nothingToCommit`));
            break;
        case `failed`:
            tellFailed(commit, tools);
            break;
        default:
            return;
    }
    // Heard: put away, so a window that connects next does not say it again.
    void dropHeldCommit(commit.id);
};

/** Runs in the queued commit's runner (queuedCommit.ts startQueuedCommits), for as long as it runs. */
export const followHeldCommits = (tools: EndingTools): void => {
    const held = useHeldCommits();
    const mine = (commit: QueuedCommit): boolean => commit.by === undefined || commit.by.toLowerCase() === useAuth().user.value?.email.toLowerCase();
    const heard = new Set<string>();
    // Those seen standing here before they ended: what an ending leaves in the review is from before it only then.
    const stood = new Set<string>();
    watch(
        held,
        (commits) => {
            for (const commit of commits) {
                if (!commitEnded(commit)) {
                    stood.add(commit.id);
                    continue;
                }
                if (heard.has(commit.id)) {
                    continue;
                }
                heard.add(commit.id);
                const watched = stood.delete(commit.id);
                if (watched && commit.state !== `withdrawn`) {
                    commitEndedIn(scopeOf(commit.view), commit.repos, commit.state === `committed` ? `recorded` : `settled`);
                }
                if (mine(commit)) {
                    tell(commit, watched, tools);
                }
            }
        },
        { immediate: true },
    );

    const takeBack = (which: (commit: QueuedCommit | AskedCommit) => boolean): void => {
        if (!heldCommitsOffered()) {
            return;
        }
        withdrawAsked(which);
        for (const commit of held.value.filter((one) => one.state === `waiting` && mine(one) && which(one))) {
            void dropHeldCommit(commit.id);
        }
    };
    // Typed over by this reader: the message is theirs now, which they commit themselves. Each edit, since a commit of work
    // still landing may have been pressed with words of theirs already in the box.
    watch(() => (boxIsYours.value ? commitMessage.value : undefined), (typed) => {
        if (typed !== undefined) {
            takeBack((commit) => pressedIn(commit, workspaceView.value));
        }
    });
    // The chip moved off the conversation by this reader: another commit, or none.
    watch(namedAfter, (now, before) => {
        if (before !== undefined && now !== before) {
            takeBack((commit) => commit.origin === before);
        }
    });
};
