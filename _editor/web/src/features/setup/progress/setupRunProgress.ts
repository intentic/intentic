import type { IcLine } from "@intentic/sandbox-run/ic-events";
import { advance, type Progress, type SetupStep, setupSteps, startProgress } from "@intentic/sandbox-run/setup-progress";
import { t } from "@intentic/ui/i18n";
import type { ProgressStep } from "../../../components/progress/stagedSteps";

// A SANDBOX BEING SET UP ON A COMPUTER, AS THE READER SEES IT: the run's own lines read by the same engine the desktop
// app reads its install with (sandbox-run's setup-progress.ts), said in this page's words, and drawn by the card every
// long run on a machine is drawn with (<StagedProgress>: its steps, a bar sized by them, the log one press away). Pure,
// so every state is tested by value (setupRunProgress.test.ts). Each line is folded in as it is heard, into the run's own
// entry in the ledger (flow/useSetupOnMachine.ts), since the engine times a quiet step by when its line came;
// useSetupRunProgress.ts reads it against the clock.

/**
 * The plan of a press on a computer that is already connected: it runs `ic sandbox connect` itself, so there is no
 * installer to fetch, and the computer already runs Docker or the Intentic engine, or it would not have been offered
 * (setupDoors). Nothing of a folder is synced by that press. An unknown image reads as a download, the honest side.
 */
export const machinePlan = (): readonly SetupStep[] =>
    setupSteps({ dockerReady: true, syncing: false, os: `linux` }).filter((step) => step.phase !== `fetching-ic`);

// The step's row in this page's words, by the phase ic prints.
const stepLabel = (phase: string): string => {
    switch (phase) {
        case `fetching-ic`:
            return t(`setup.setupRunProgress.step.fetchingIc`);
        case `checking-docker`:
            return t(`setup.setupRunProgress.step.checkingDocker`);
        case `installing-docker`:
            return t(`setup.setupRunProgress.step.installingDocker`);
        case `preflight`:
            return t(`setup.setupRunProgress.step.preflight`);
        case `claiming-code`:
            return t(`setup.setupRunProgress.step.claimingCode`);
        case `pulling-image`:
            return t(`setup.setupRunProgress.step.pullingImage`);
        case `starting-sandbox`:
            return t(`setup.setupRunProgress.step.startingSandbox`);
        case `waiting-health`:
            return t(`setup.setupRunProgress.step.waitingHealth`);
        case `desktop-sync`:
            return t(`setup.setupRunProgress.step.desktopSync`);
        case `verifying`:
            return t(`setup.setupRunProgress.step.verifying`);
        case `connecting-machine`:
            return t(`setup.setupRunProgress.step.connectingMachine`);
        default:
            return phase;
    }
};

/** The plan as <StagedProgress> draws it: each step named, and sized by its share of the whole. */
export const stagedPlan = (plan: readonly SetupStep[]): readonly ProgressStep[] => {
    const whole = Math.max(
        plan.reduce((sum, step) => sum + step.weight, 0),
        1,
    );
    return plan.map((step) => ({ key: step.phase, label: stepLabel(step.phase), note: ``, weight: step.weight / whole }));
};

/** A press's run as the ledger keeps it: the engine's own state, and when each of its steps was first heard. */
export interface SetupRun {
    readonly progress: Progress;
    readonly stageAt: Partial<Record<string, number>>;
    readonly endedAt: number | undefined;
}

export const startSetupRun = (now: number): SetupRun => ({ progress: startProgress(machinePlan(), now), stageAt: {}, endedAt: undefined });

export const foldSetupRun = (run: SetupRun, line: IcLine, now: number): SetupRun => {
    const progress = advance(run.progress, { kind: `line`, ...line }, now);
    const phase = progress.plan[progress.index]?.phase;
    const heard = phase === undefined || run.stageAt[phase] !== undefined;
    return { ...run, progress, stageAt: heard ? run.stageAt : { ...run.stageAt, [phase]: now } };
};

/** The run ended, by the machine's own word on how it went. */
export const settleSetupRun = (run: SetupRun, ok: boolean, now: number): SetupRun => ({
    ...run,
    progress: advance(run.progress, { kind: `exit`, ok }, now),
    endedAt: now,
});
