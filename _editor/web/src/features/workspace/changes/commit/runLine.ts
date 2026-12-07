import { sameScope, SHARED_SCOPE, workspaceView } from "../../../../app/workspaceScope";
import type { IndexRun } from "@intentic/sandbox-contract/schemas/git/index-run";
import { formatCount } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { t } from "@intentic/ui/i18n";
import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from "vue";
import { cancelIndexRun, followedRuns } from "../../../../models/changes/indexRuns";

// THE ONE LINE A STAGE OR COMMIT RUN GETS (models/changes/indexRuns.ts), in whichever Changes panel's press bar is open:
// the oldest run's phase, the rest counted, each on the hover, and once a run looks stuck, one Stop that kills git in every
// repo. Derived here and only here, so the panels draw it rather than each deciding when it shows (the bar used to read
// one source for "Committing…" and this one for its phase, and drew both).

// A stage run says nothing until it has run this long. Most answer well inside it, and a line appearing and going again
// in under a second moved the bar for nothing: the press's own spinner already says a run is under way. A commit's line
// is there from the press (the bar says "Committing…" in the same words before the run is read).
const SLOW_RUN_MS = 1_000;
// Stop is an escape hatch, not part of a commit: hooks and a big stage routinely take a few seconds, and a Stop that
// showed after one crowded every ordinary commit's bar with a press nobody wanted. It shows once a run has gone long
// enough to look stuck.
const STUCK_RUN_MS = 10_000;

export interface RunLine {
    /** The oldest run's phase, in words. */
    readonly words: string;
    /** How many more repos have a run going. */
    readonly others: number;
    /** Each repo's phase, for the hover, once the line speaks for more than one. */
    readonly tip: string | undefined;
    /** The last read of a run failed: still following, said rather than a frozen phase. */
    readonly lostContact: boolean;
    /** The oldest run has outlasted a moment: a stage run's line is worth its room. */
    readonly slow: boolean;
    /** A run has gone long enough to look stuck: the Stop is worth its room. */
    readonly stuck: boolean;
    readonly stop: () => void;
}

/**
 * What a run in `repo` is doing; a commit, or a run not read yet, is committing. A run waiting in a repo `deriving` names
 * waits on the files a land's derived writers are writing there (GitChanges.deriving), not on a lock it cannot name.
 */
export const phaseWords = (repo: string, run: IndexRun | undefined, deriving: readonly string[] = []): string => {
    const total = run?.files?.total;
    switch (run?.phase) {
        case `waiting`:
            return deriving.includes(repo) ? t(`workspace.indexRunPrompt.waitingDerived`, { repo }) : t(`workspace.indexRunPrompt.waiting`, { repo });
        case `counting`:
            return t(`workspace.indexRunPrompt.counting`, { repo });
        case `staging`:
            return total === undefined
                ? t(`workspace.indexRunPrompt.staging`, { repo })
                : t(`workspace.indexRunPrompt.stagingFiles`, { repo, count: formatCount(total) }, total);
        default:
            return t(`workspace.indexRunPrompt.committing`, { repo });
    }
};

/** The runs this tab follows, as the one line a bar draws for them; undefined while none runs. */
export const useRunLine = (deriving: MaybeRefOrGetter<readonly string[]> = []): ComputedRef<RunLine | undefined> => {
    const following = computed(() => [...followedRuns.value.values()].filter((followed) => followed.run.status === `running` && sameScope(followed.view ?? SHARED_SCOPE, workspaceView.value)));
    // Whole seconds: nothing here moves faster than the slow (1 s) and stuck (10 s) marks it waits for.
    const now = useNow(() => following.value.length > 0);
    return computed(() => {
        const runs = following.value;
        const [lead] = runs;
        const ran = (ms: number): boolean => runs.some((followed) => now.value - followed.since >= ms);
        const slow = ran(SLOW_RUN_MS);
        if (lead === undefined || !(slow || runs.some((followed) => followed.run.op === `commit`))) {
            return undefined;
        }
        return {
            words: phaseWords(lead.run.repo, lead.run, toValue(deriving)),
            others: runs.length - 1,
            tip: runs.length > 1 ? runs.map((followed) => phaseWords(followed.run.repo, followed.run, toValue(deriving))).join(`\n`) : undefined,
            lostContact: runs.some((followed) => followed.lostContact),
            slow,
            stuck: ran(STUCK_RUN_MS),
            stop: () => {
                for (const followed of runs) {
                    void cancelIndexRun(followed.run.repo, followed.view);
                }
            },
        };
    });
};
