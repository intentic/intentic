import type { Tip } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// The Commit press's hover (CommitPress.vue): what the press will record, and the chord that presses it from the box.
// Held, it says what for: the repos being committed (the line beside it may have no room to), what a queued one waits
// on, or what is missing.

export interface CommitTipFacts {
    /** The commit under way, in words. */
    readonly running: string | undefined;
    /** Queued on the lit chip's message (queuedCommit.ts), or able to be. */
    readonly queued: boolean;
    readonly canQueue: boolean;
    /** What it waits on, or would, is the work itself landing. */
    readonly onLand: boolean;
    /** Whose message a queued press waits on. */
    readonly origin: string | undefined;
    /** Unresolved conflicts across the listed repos; any stops the press. */
    readonly conflicted: number;
    readonly stagesFirst: boolean;
    /** Why a press would do nothing. */
    readonly blocker: string | undefined;
    readonly changes: number;
    readonly staged: number;
    readonly stagedRepos: number;
    /** The chord, or undefined where there is no keyboard to press it with. */
    readonly keys: string | undefined;
}

export const commitTip = (facts: CommitTipFacts): Tip | undefined => {
    const { keys } = facts;
    if (facts.running !== undefined) {
        return { title: facts.running };
    }
    const files = { label: t(`shared.files`), value: facts.staged };
    if (facts.queued) {
        return facts.onLand
            ? { title: t(`workspace.reviewPanel.queuedLandingLine`), note: t(`workspace.reviewPanel.queuedNote`) }
            : { title: t(`workspace.reviewPanel.queuedLine`), rows: [files], note: t(`workspace.reviewPanel.queuedNote`) };
    }
    if (facts.canQueue && facts.onLand) {
        return { title: t(`workspace.reviewPanel.commitWhenLanded`), keys };
    }
    if (facts.canQueue) {
        return {
            title: t(`workspace.reviewPanel.commitWhenWritten`),
            keys,
            rows: [files],
            note: t(`workspace.reviewPanel.commitWhenWrittenNote`, { origin: facts.origin ?? `` }),
        };
    }
    if (facts.conflicted > 0) {
        return {
            title: t(`workspace.reviewPanel.conflicts`),
            tone: `danger`,
            rows: [{ label: t(`shared.files`), value: facts.conflicted }],
            note: t(`workspace.reviewPanel.stageToResolve`),
        };
    }
    if (facts.blocker !== undefined) {
        return { title: facts.blocker };
    }
    if (facts.stagesFirst) {
        return { title: t(`workspace.reviewPanel.stageAllFirst`), keys, rows: [{ label: t(`shared.changes`), value: facts.changes }] };
    }
    const spread = facts.stagedRepos > 1;
    return {
        title: spread
            ? `${t(`workspace.reviewPanel.commit`)} ${t(`workspace.reviewPanel.repos`, { count: facts.stagedRepos }, facts.stagedRepos)}`
            : t(`workspace.reviewPanel.commit`),
        keys,
        rows: [files],
        note: spread ? t(`workspace.reviewPanel.onePerRepo`) : undefined,
    };
};
