import { t } from "@intentic/ui/i18n";

// WHY A PRESS OF COMMIT WOULD DO NOTHING, in one place: what greys the button out, what its hover says for it, and what
// Ctrl+Enter answers with, since a silently ignored chord just gets retried harder.

interface PressFacts {
    /** An unresolved conflict in any listed repo: a commit spans repos sharing one message, and git would refuse mid-batch. */
    readonly conflicts: boolean;
    /** The repos of this box with a commit going. */
    readonly committing: readonly string[];
    /** A discard is running in a repo the commit would record: the rows it is removing are still listed. */
    readonly discarding: boolean;
    /** How many repos the commit would record. */
    readonly targets: number;
    /** Work is on its way in, to be staged once it lands. */
    readonly landing: boolean;
}

/** Every reason but the message's own and a passing git action: these also stop a queued press (queuedCommit.ts). */
export const pressBlocker = ({ conflicts, committing, discarding, targets, landing }: PressFacts): string | undefined => {
    if (conflicts) {
        return t(`workspace.reviewPanel.blockedByConflicts`);
    }
    // Ahead of "nothing to commit": mid-commit the rows are still listed, so this is the honest reason, not a count about to change.
    if (committing.length > 0) {
        return t(`workspace.reviewPanel.stillCommitting`, { repos: committing.join(`, `) });
    }
    if (discarding) {
        return t(`workspace.words.discarding`);
    }
    if (targets > 0) {
        return undefined;
    }
    return landing ? t(`workspace.reviewPanel.stagesOnceLanded`) : t(`workspace.reviewPanel.nothingToCommit`);
};

interface CommitFacts {
    /** `pressBlocker`'s answer. */
    readonly press: string | undefined;
    readonly message: string;
    /** Another git action is running in this copy. */
    readonly busy: boolean;
}

/** Undefined when Commit would commit. */
export const commitBlocker = ({ press, message, busy }: CommitFacts): string | undefined => {
    if (press !== undefined) {
        return press;
    }
    if (message.trim() === ``) {
        return t(`workspace.reviewPanel.writeMessageFirst`);
    }
    return busy ? t(`workspace.reviewPanel.anotherGitAction`) : undefined;
};
