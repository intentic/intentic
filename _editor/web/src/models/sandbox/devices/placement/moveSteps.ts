import { SANDBOX_MOVE_OFFLINE_STEPS, type SandboxMoveLine, type SandboxMovePlanAnswer } from "@intentic/sandbox-contract/schemas/device-move";
import { formatBinaryBytes, formatElapsed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

// A MOVE IN THE READER'S WORDS (2026-12-09): the plan said as one sentence before the press, and the steps both ics print
// while it runs (schemas/device-move.ts names them) said as one line with a bar on the sandbox's own card. Pure, so the
// placement board, a sandbox's "Move to…" and its Overview say the same thing about the same move (moveSteps.test.ts).

type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;
type ProgressLine = Extract<SandboxMoveLine, { kind: `progress` }>;

/** How many days the old computer keeps its stopped copy (ic's engine/moves.blood KEEP_DAYS), which "move it back" leans on. */
const KEEP_DAYS = 7;

/** What the strip says before the press: what happens to the sandbox, then the way back. */
export interface PlanWords {
    readonly lead: string;
    readonly net: string;
}

const offlineFor = (plan: PlanOk): string | undefined => (plan.offlineMs === undefined ? undefined : formatElapsed(Math.max(1, Math.round(plan.offlineMs / 1000))));

const leadOf = (plan: PlanOk): string => {
    const size = formatBinaryBytes(plan.bytes);
    const offline = offlineFor(plan);
    if (!plan.running) {
        return t(`sandbox.placement.plan.stopped`, { size });
    }
    if (plan.base) {
        return offline === undefined ? t(`sandbox.placement.plan.base`) : t(`sandbox.placement.plan.baseFor`, { offline });
    }
    if (plan.warm) {
        return offline === undefined ? t(`sandbox.placement.plan.warm`, { size }) : t(`sandbox.placement.plan.warmFor`, { size, offline });
    }
    return offline === undefined ? t(`sandbox.placement.plan.cold`, { size }) : t(`sandbox.placement.plan.coldFor`, { size, offline });
};

/** The plan as the strip says it: warm or cold, the base, the page reconnecting when it is this one, and the way back. */
export const planWords = (plan: PlanOk): PlanWords => ({
    lead: plan.self ? `${leadOf(plan)} ${t(`sandbox.placement.plan.self`)}` : leadOf(plan),
    net: t(`sandbox.placement.plan.net`, { from: plan.from.name, days: KEEP_DAYS }, KEEP_DAYS),
});

/** Whether "When idle" means anything for this move: only a warm move of a running sandbox holds its stop. */
export const idleChoice = (plan: PlanOk): boolean => plan.warm && plan.running;

// ---- While it runs ----

/** Where a running move stands, folded from its lines. */
export interface MoveProgress {
    readonly step: string | undefined;
    /** The step in words, or the line's own text for a step this build has no words for. */
    readonly words: string | undefined;
    readonly done: number | undefined;
    readonly total: number | undefined;
    /** It has stopped for the last stretch: from `stopping` until it starts on the other computer. */
    readonly offline: boolean;
    /** The daemon said the sandbox serving the page is about to stop: the stream ends without a verdict. */
    readonly handover: boolean;
    /** It copied while running, so what crosses after the stop is only what changed since. */
    readonly warmed: boolean;
}

export const MOVE_STARTED: MoveProgress = { step: undefined, words: undefined, done: undefined, total: undefined, offline: false, handover: false, warmed: false };

// The steps this build has words for. `moved` and `failed` come from both sides; `handover` is the daemon's alone.
const STEP_WORDS = {
    plan: () => t(`sandbox.placement.step.plan`),
    connected: (to: string) => t(`sandbox.placement.step.connected`, { to }),
    checking: (to: string) => t(`sandbox.placement.step.checking`, { to }),
    pulling: (to: string) => t(`sandbox.placement.step.pulling`, { to }),
    building: (to: string) => t(`sandbox.placement.step.building`, { to }),
    listening: (to: string) => t(`sandbox.placement.step.connected`, { to }),
    warm: () => t(`sandbox.placement.step.warm`),
    "waiting-idle": () => t(`sandbox.placement.step.waitingIdle`),
    stopping: () => t(`sandbox.placement.step.stopping`),
    sending: () => t(`sandbox.placement.step.sending`),
    receiving: () => t(`sandbox.placement.step.sending`),
    verdict: (to: string) => t(`sandbox.placement.step.verdict`, { to }),
    starting: (to: string) => t(`sandbox.placement.step.starting`, { to }),
    "waiting-tunnel": () => t(`sandbox.placement.step.waitingTunnel`),
    moved: (to: string) => t(`sandbox.placement.step.moved`, { to }),
    handover: () => t(`sandbox.placement.step.handover`),
} satisfies Record<string, (to: string) => string>;

const isKnownStep = (step: string): step is keyof typeof STEP_WORDS => Object.hasOwn(STEP_WORDS, step);

// After the stop a warm move sends what changed since its copy; a cold one sends the whole sandbox.
const stepWords = (step: string, side: ProgressLine[`side`], to: string, warmed: boolean): string | undefined => {
    if ((side === `daemon`) !== (step === `handover`) || !isKnownStep(step)) {
        return undefined;
    }
    return step === `sending` && !warmed ? t(`sandbox.placement.step.copying`, { to }) : STEP_WORDS[step](to);
};

/**
 * One progress line folded into where the move stands. A step with a bar keeps the bar until the next step; the target's
 * `receiving` repeats the source's `sending`, so it only moves the bar. Offline is sticky from `stopping` until `moved`,
 * when it runs again on the other computer.
 */
export const foldMoveLine = (progress: MoveProgress, line: ProgressLine, to: string): MoveProgress => {
    const step = line.step;
    if (step === undefined) {
        return line.text === undefined || progress.step !== undefined ? progress : { ...progress, words: line.text };
    }
    const words = stepWords(step, line.side, to, progress.warmed) ?? line.text ?? progress.words;
    const sameStep = step === progress.step || (step === `receiving` && progress.step === `sending`);
    return {
        step: sameStep ? progress.step : step,
        words: sameStep ? progress.words : words,
        done: line.done ?? (sameStep ? progress.done : undefined),
        total: line.total ?? (sameStep ? progress.total : undefined),
        offline: step !== `moved` && (progress.offline || SANDBOX_MOVE_OFFLINE_STEPS.has(step)),
        handover: progress.handover || step === `handover`,
        warmed: progress.warmed || step === `warm`,
    };
};

/** The bar's share, 0 to 1, while the step reports one. */
export const moveShare = (progress: MoveProgress): number | undefined =>
    progress.done === undefined || progress.total === undefined || progress.total <= 0 ? undefined : Math.min(1, progress.done / progress.total);

/** The sandbox's state while it moves, beside the step: still running before the stop, offline after it, nothing once moved. */
export const movePhase = (progress: MoveProgress, running: boolean): string | undefined => {
    if (progress.step === `moved`) {
        return undefined;
    }
    if (progress.offline) {
        return t(`sandbox.placement.phase.offline`);
    }
    return running ? t(`sandbox.placement.phase.running`) : undefined;
};

/** The bytes under the bar, when the step counts them: "4.2 GiB of 18 GiB". */
export const moveBytes = (progress: MoveProgress): string | undefined =>
    progress.done === undefined || progress.total === undefined
        ? undefined
        : t(`sandbox.placement.ofBytes`, { done: formatBinaryBytes(progress.done), total: formatBinaryBytes(progress.total) });
