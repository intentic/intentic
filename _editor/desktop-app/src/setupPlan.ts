import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { HandedSetupWords, SetupBar } from "./desktop";

// THIS APP'S WORDS FOR A SETUP'S PROGRESS. The app reads the run (src-tauri/src/setup_bar.rs: the plan, its weights, the lines
// that move it, the estimate); this file names each step for the checklist and says the estimate in this app's catalog.

// Each step's checklist row, by phase. Windows says what its first check looks at, and sets Docker up rather than
// installing it, since that is WSL and the engine as much as Docker.
const labelOf = (phase: string, windows: boolean): string => {
    switch (phase) {
        case `fetching-ic`:
            return t(`desktop.setupPlan.fetchInstaller`);
        case `checking-docker`:
            return windows ? t(`desktop.setupPlan.checkDockerNeeds`) : t(`desktop.setupPlan.checkDocker`);
        case `installing-docker`:
            return windows ? t(`desktop.setupPlan.setUpDocker`) : t(`desktop.setupPlan.installDocker`);
        case `preflight`:
            return t(`desktop.setupPlan.checkDevice`);
        case `claiming-code`:
            return t(`desktop.setupPlan.redeemSetupCode`);
        case `pulling-image`:
            return t(`desktop.setupPlan.downloadSandboxImage`);
        case `starting-sandbox`:
            return t(`desktop.setupPlan.startSandbox`);
        case `waiting-health`:
            return t(`desktop.setupPlan.waitToComeUp`);
        case `desktop-sync`:
            return t(`desktop.setupPlan.setUpFolderSync`);
        case `verifying`:
            return t(`desktop.setupPlan.checkAnswers`);
        case `connecting-machine`:
            return t(`desktop.setupPlan.connectDevice`);
        default:
            return phase;
    }
};

export interface StepView {
    readonly phase: string;
    /** The checklist row: what this step is, in the reader's terms rather than the script's. */
    readonly label: string;
    readonly state: `done` | `running` | `waiting` | `stopped`;
    /** Only on the running row: what the script is saying about it right now. */
    readonly detail: string | undefined;
    /** This step's share of the whole plan (0..1), so the bar can be drawn in the plan's own proportions. */
    readonly share: number;
}

export interface ProgressView {
    readonly steps: readonly StepView[];
    readonly percent: number;
    /** "about 3 min left", or undefined when there is nothing honest to say yet. */
    readonly remaining: string | undefined;
}

const aboutMinutes = (minutes: number): string => t(`desktop.setupPlan.aboutMinutes`, { count: minutes }, minutes);
const remainingOf = (seconds: number): string => (seconds < 60 ? t(`desktop.setupPlan.lessThanMinute`) : aboutMinutes(Math.round(seconds / 60)));

// The running row's line: the script's own sentence, except while ic counts the pull's bytes, which say more.
const detailOf = (bar: SetupBar): string | undefined => {
    const download = bar.download;
    if (download === undefined) {
        return bar.detail;
    }
    return download.loading
        ? t(`desktop.setupPlan.loadingImage`)
        : t(`desktop.setupPlan.downloadedOf`, { done: formatBytes(download.done), total: formatBytes(download.total) });
};

/** The bar as the card draws it, in the reader's language. */
export const progressView = (bar: SetupBar, windows: boolean): ProgressView => ({
    steps: bar.steps.map((step) => ({
        ...step,
        label: labelOf(step.phase, windows),
        detail: step.state === `running` ? detailOf(bar) : undefined,
    })),
    percent: bar.percent,
    remaining: bar.remainingSeconds === undefined ? undefined : remainingOf(bar.remainingSeconds),
});

// Three hours, the longest estimate worth saying in minutes; the app says a longer one as this.
const MINUTES = Array.from({ length: 180 }, (_, index) => index + 1);

/** The same words for the pages that show them as the app sends them (told.rs `Words`), its own marks left in. */
export const setupWords = (): HandedSetupWords => ({
    stepOf: t(`desktop.setupPlan.stepOf`, { index: `{index}`, total: `{total}` }),
    lessThanMinute: t(`desktop.setupPlan.lessThanMinute`),
    minutes: MINUTES.map(aboutMinutes),
    notStopped: t(`desktop.setup.stuckInstallerNotStopped`, { error: `{error}` }),
});
