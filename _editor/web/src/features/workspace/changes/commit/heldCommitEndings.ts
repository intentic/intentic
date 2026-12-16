import type { QueuedCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { t } from "@intentic/ui/i18n";
import { watch } from "vue";
import { workspaceView } from "../../../../app/workspaceScope";
import { useAuth } from "../../../../client/auth/useAuth";
import { useSandboxScope } from "../../../../client/sandbox/scope/useSandboxScope";
import type { useNotifications } from "../../../../workbench/notifications/notifications";
import { boxIsYours, commitMessage, nameCommitAfter, namedAfter } from "./commitMessage";
import { commitEnded, dropHeldCommit, heldCommitsOffered, pressedIn, useHeldCommits } from "./heldCommits";

// HOW A COMMIT THE SANDBOX HELD ENDED, SAID IN THIS WINDOW (heldCommits.ts). The sandbox commits whoever is looking and
// keeps the ending until somebody hears it, so a window that connects later still says it. Said once per window, and
// only to the person who pressed: a commit leaves the box and the chip as the panel's own commit leaves them; one that
// ended without a commit says why on the panel's line, or as a receipt away from it, and is then put away so the next
// window does not say it again. A commit is left in the list for every window of this reader to clear its own box by.
//
// It also takes back what only this window knows the reader took back since the press: text typed into the box makes
// the message theirs, and a chip moved off the conversation is another commit.

export interface EndingTools {
    /** A refusal: on the panel's line when one is open, else as a receipt. */
    readonly refuse: (reason: string) => void;
    readonly report: ReturnType<typeof useNotifications>[`report`];
    /** Whether a Changes panel is open to say it on its line. */
    readonly panelOpen: () => boolean;
    /** The drafting ended with no message: said on the panel's line only, since the drafting receipt already said it. */
    readonly noMessage: (reason: string) => void;
}

// What one ended commit leaves behind in this window.
const tell = (at: string | undefined, commit: QueuedCommit, tools: EndingTools): void => {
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
            return;
        case `withdrawn`:
            if (commit.why === `unwritten` && tools.panelOpen()) {
                tools.noMessage(t(`workspace.reviewPanel.noMessageWritten`));
            }
            break;
        case `refused`:
            tools.refuse(commit.why === `conflicts` ? t(`workspace.reviewPanel.blockedByConflicts`) : t(`workspace.reviewPanel.nothingToCommit`));
            break;
        case `failed`: {
            // Git's own words, when it gave any, are the detail.
            const title = t(`workspace.useChanges.commitFailed`);
            tools.report(commit.reason === undefined ? { tone: `problem`, title } : { tone: `problem`, title, detail: commit.reason });
            break;
        }
        default:
            return;
    }
    // Heard: put away, so a window that connects next does not say it again.
    void dropHeldCommit(at, commit.id);
};

/** Runs in the queued commit's runner (queuedCommit.ts startQueuedCommits), for as long as it runs. */
export const followHeldCommits = (tools: EndingTools): void => {
    // The sandbox this runner was started for, which it follows until the next switch starts it again.
    const scope = useSandboxScope();
    const held = useHeldCommits(scope.at);
    const mine = (commit: QueuedCommit): boolean => commit.by === undefined || commit.by.toLowerCase() === useAuth().user.value?.email.toLowerCase();
    const heard = new Set<string>();
    watch(
        held,
        (commits) => {
            for (const commit of commits) {
                if (commitEnded(commit) && !heard.has(commit.id) && mine(commit)) {
                    heard.add(commit.id);
                    tell(scope.at(), commit, tools);
                }
            }
        },
        { immediate: true },
    );

    const takeBack = (which: (commit: QueuedCommit) => boolean): void => {
        if (!heldCommitsOffered(scope.at())) {
            return;
        }
        for (const commit of held.value.filter((one) => one.state === `waiting` && mine(one) && which(one))) {
            void dropHeldCommit(scope.at(), commit.id);
        }
    };
    // Typed over by this reader: the message is theirs now, which they commit themselves.
    watch(boxIsYours, (yours, was) => {
        if (yours && !was) {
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
