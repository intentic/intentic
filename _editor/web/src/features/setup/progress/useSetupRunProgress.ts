import { tick } from "@intentic/sandbox-run/setup-progress";
import { type NoticeModel, useNow } from "@intentic/ui/async";
import { computed, type ComputedRef } from "vue";
import type { ProgressStep } from "../../../components/progress/stagedSteps";
import { type SetupRunView, setupRunView } from "../../../components/progress/phasedRunView";
import type { OperationView } from "../../../workbench/operations/operations";
import { type SetupRun, stagedPlan } from "./setupRunProgress";

// A RUN'S PROGRESS AGAINST THE CLOCK, which moves the bar on between lines while the run goes: what <StagedProgress> takes.

export interface SetupRunProgress extends SetupRunView {
    readonly steps: readonly ProgressStep[];
    /** When each step was first heard, for the step's own clock. */
    readonly stageAt: Partial<Record<string, number>>;
    readonly startedAt: number;
    readonly endedAt: number | undefined;
}

/** The press's run in the ledger (useSetupOnMachine's `run`). */
export type SetupRunSource = Pick<OperationView<string, NoticeModel, SetupRun>, "busy" | "lines" | "progress">;

export const useSetupRunProgress = ({ busy, lines, progress }: SetupRunSource): ComputedRef<SetupRunProgress | undefined> => {
    const now = useNow(busy);
    return computed(() => {
        const state = progress.value;
        // A press refused before the machine said a word has no steps to draw, only its failure.
        if (state === undefined || (!busy.value && lines.value.length === 0)) {
            return undefined;
        }
        return {
            ...setupRunView(tick(state.progress, now.value), now.value),
            steps: stagedPlan(state.progress.plan),
            stageAt: state.stageAt,
            startedAt: state.progress.startedAt,
            endedAt: state.endedAt,
        };
    });
};
