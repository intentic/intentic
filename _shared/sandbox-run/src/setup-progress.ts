import { SETUP_PLANS } from "./generated/setup-plans.js";
import { eventOf, type IcEvent, type IcLine } from "./ic-events.js";

// A SANDBOX'S SETUP, READ OFF WHAT IT SAYS: the one reader of `ic sandbox connect`'s run for every TypeScript window that
// shows a setup going, the desktop app's own install (its setupPlan.ts) and the web's press on a connected machine
// (features/setup/progress) alike. Before 2026-10-21 it lived in the desktop app alone, and the web drew the same run as
// a raw log.
//
// The run is a full plan drawn up front, steps that won't happen on this machine left out; ic's own steps move a cursor
// down it. Weights are seconds, only ever compared to each other and to observed pace, never shown, so a wrong one just
// skews the estimate. No words live here: each window names the steps and says the estimate in its own catalog.

export interface SetupStep {
    /** The phase id a step names it by. */
    readonly phase: string;
    /** Roughly how long it takes on a normal machine, in seconds. Only ever compared, never shown. */
    readonly weight: number;
}

export interface PlanInput {
    /** Docker is already up, so nothing has to be installed first, the plan's one big conditional step. */
    readonly dockerReady: boolean;
    /** This setup also enrols desktop sync (the setup link carried a folder). */
    readonly syncing: boolean;
    /** `windows` swaps the first two steps. */
    readonly os: string;
    /**
     * The sandbox image is on this machine already, so the setup's pull has at most a release's new layers to bring
     * down (commands.rs `sandbox_image_ready`). Unknown reads as absent: the pull's share then waits on the bar for a download
     * that may never come, which is the honest side to be wrong on.
     */
    readonly imageReady?: boolean | undefined;
}

/** The setup's plan on a machine: its steps in the order they run, from the table ic itself plans by (ic-client's plan.blood). */
export const setupSteps = (input: PlanInput): readonly SetupStep[] => {
    const key = [
        input.os === `windows` ? `windows` : `unix`,
        ...(input.dockerReady ? [`docker`] : []),
        ...(input.syncing ? [`sync`] : []),
        ...(input.imageReady === true ? [`image`] : []),
    ].join(`+`);
    return (SETUP_PLANS[key] ?? []).map(([phase, weight]) => ({ phase, weight }));
};

/** A download reading, kept for the rate. */
export interface Sample {
    readonly at: number;
    readonly done: number;
}

/** The sandbox image's bytes, while ic reports them (only during the pull). */
export interface Download {
    /** Bytes in, never allowed to fall. */
    readonly done: number;
    readonly total: number;
    /**
     * Where the running step's fraction stood when the first reading came, and the bytes in by then: the bytes still to
     * come draw the rest of the step from there, so a reading that arrives after the clock had moved the bar on never
     * holds it still while bytes keep coming.
     */
    readonly base: number;
    readonly from: number;
    /** The readings of the last minute, oldest first: what the rate is measured over. */
    readonly samples: readonly Sample[];
    /** When the last byte came: Docker loading the image is what is left of the step, timed from here. */
    readonly completeAt: number | undefined;
}

/** What the run said: a line of its output, its end, or anything else (an announcement), which moves nothing. */
export type ProgressEvent = ({ readonly kind: `line` } & IcLine) | { readonly kind: `exit`; readonly ok: boolean } | { readonly kind: `started` };

export interface Progress<S extends SetupStep = SetupStep> {
    readonly plan: readonly S[];
    /** Which plan step is running: an index, or -1 before the first marker arrives. */
    readonly index: number;
    /** The running step's own sentence, as the script said it, the detail under the row. */
    readonly detail: string;
    /** Layer id → its latest state, for the pull's real fraction. Cleared whenever the step changes. */
    readonly layers: Readonly<Record<string, number>>;
    /** ic's byte readings for the pull, which outrank the layers and the clock. Cleared whenever the step changes. */
    readonly download?: Download | undefined;
    readonly startedAt: number;
    readonly stepStartedAt: number;
    /** Never allowed to fall, since docker's reported totals can grow mid-pull. */
    readonly percent: number;
    /**
     * Where an earlier attempt of the same setup left the bar: this attempt draws the rest of the way from there. A run
     * that stops on a question and is started again re-examines the machine from the top, and a bar that dropped from
     * 10% back to nothing read as the work just done being thrown away.
     */
    readonly floor: number;
    /** Set once the run ends, so the bar stops moving and the estimate disappears. */
    readonly ended: `ok` | `failed` | undefined;
}

export const startProgress = <S extends SetupStep>(plan: readonly S[], now: number, floor = 0): Progress<S> => ({
    plan,
    index: -1,
    detail: ``,
    layers: {},
    startedAt: now,
    stepStartedAt: now,
    percent: floor,
    floor,
    ended: undefined,
});

// How much of THIS attempt's share of the bar (from its floor up) is behind it, 0..1: what pace and estimate measure.
const ownShare = (state: Progress): number => Math.max(0, (state.percent - state.floor) / Math.max(100 - state.floor, 1));

const total = (plan: readonly SetupStep[]): number => plan.reduce((sum, step) => sum + step.weight, 0);

// Where a step with nothing to report but the clock stands, 0..1: elapsed time against its weight, straight up to
// the knee, then ever slower towards the cap without reaching it. A hard stop at the cap froze the bar for as long as
// the step overran its weight (the 2.2 GB pull, 2026-10-12: 53% for nineteen minutes, which the workspace read as the
// app being gone); this keeps it creeping for as long as the step runs, and only the script's own line marks the step
// done. Past the knee the gap left to the cap halves once the step has run on by twice that gap (in weights), drops to
// a third after four times it, and so on: an hour-long overrun still moves the bar.
export const approach = (x: number, knee = 0.6, cap = 0.9): number => {
    if (x <= knee) {
        return Math.max(0, x);
    }
    const gap = cap - knee;
    return cap - gap / (1 + (x - knee) / (2 * gap));
};

// The bytes take the step to DOWNLOAD_CAP; Docker loading the image takes it the rest of the way towards LOADED_CAP, on
// the clock from the last byte, LOAD_SECONDS being roughly what a 2 GB load takes.
const DOWNLOAD_CAP = 0.9;
const LOADED_CAP = 0.98;
const LOAD_SECONDS = 60;
// The rate is measured over the last minute of readings, and only once they span ten seconds.
const RATE_WINDOW_MS = 60_000;
const RATE_MIN_SPAN_MS = 10_000;

const downloadFraction = (download: Download, now: number): number => {
    if (download.completeAt !== undefined) {
        const loading = (now - download.completeAt) / (LOAD_SECONDS * 1000);
        return DOWNLOAD_CAP + (LOADED_CAP - DOWNLOAD_CAP) * approach(loading, 0.5, 1);
    }
    const share = (download.done - download.from) / Math.max(download.total - download.from, 1);
    return download.base + (DOWNLOAD_CAP - download.base) * Math.min(Math.max(share, 0), 1);
};

/** Bytes per second over the last minute of readings; undefined until they span enough time, or while none arrive. */
export const downloadRate = (download: Download | undefined): number | undefined => {
    const first = download?.samples[0];
    const last = download?.samples.at(-1);
    if (first === undefined || last === undefined || last.at - first.at < RATE_MIN_SPAN_MS) {
        return undefined;
    }
    const rate = (last.done - first.done) / ((last.at - first.at) / 1000);
    return rate > 0 ? rate : undefined;
};

/** Fraction (0..1) through the running step: ic's bytes if any, else docker's layers, else the clock (`approach`).
 * Always short of 100%, since only the script's own line marks a step done. */
export const stepFraction = (state: Progress, now: number): number => {
    if (state.download !== undefined) {
        return downloadFraction(state.download, now);
    }
    const layers = Object.values(state.layers);
    if (layers.length > 0) {
        return layers.reduce((sum, done) => sum + done, 0) / layers.length;
    }
    const weight = state.plan[state.index]?.weight ?? 0;
    if (weight <= 0) {
        return 0;
    }
    return approach((now - state.stepStartedAt) / (weight * 1000));
};

// One of ic's readings folded in: the first one bases the bytes where the step already stood; every later one adds a
// sample, and a reading that says less than the last (a restarted fetch) never takes the bar back.
const foldDownload = (state: Progress, reading: { readonly done: number; readonly total: number }, now: number): Download => {
    const before = state.download;
    if (before === undefined || before.total !== reading.total) {
        return {
            done: reading.done,
            total: reading.total,
            base: Math.min(stepFraction(state, now), DOWNLOAD_CAP),
            from: reading.done,
            samples: [{ at: now, done: reading.done }],
            completeAt: reading.done >= reading.total ? now : undefined,
        };
    }
    const done = Math.max(before.done, reading.done);
    return {
        ...before,
        done,
        samples: [...before.samples, { at: now, done }].filter((sample) => sample.at >= now - RATE_WINDOW_MS),
        completeAt: before.completeAt ?? (done >= before.total ? now : undefined),
    };
};

const percentOf = (state: Progress, now: number): number => {
    if (state.index < 0) {
        return state.floor;
    }
    const whole = total(state.plan);
    if (whole <= 0) {
        return state.floor;
    }
    const behind = state.plan.slice(0, state.index).reduce((sum, step) => sum + step.weight, 0);
    const inside = (state.plan[state.index]?.weight ?? 0) * stepFraction(state, now);
    // Capped below 100: only the exit event says a run is actually finished.
    return Math.min(99, state.floor + (100 - state.floor) * ((behind + inside) / whole));
};

// What one event moves, the percent apart; the same state for one that is no part of the plan.
const heard = <S extends SetupStep>(state: Progress<S>, said: IcEvent | undefined, now: number): Progress<S> => {
    switch (said?.event) {
        case `step`: {
            const { phase, weight } = said;
            const at = state.plan.findIndex((planned) => planned.phase === phase);
            // An unknown phase is narration, not a step; neither is one already passed — the cursor only moves forward.
            if (at <= state.index) {
                return { ...state, detail: said.said };
            }
            return {
                ...state,
                // ic says what the step weighs on this machine once it knows better than the plan did.
                plan: weight === undefined ? state.plan : state.plan.map((planned) => (planned.phase === phase ? { ...planned, weight } : planned)),
                index: at,
                detail: said.said,
                // A step's layers and bytes belong to that step, and the pull is the only step that has any.
                layers: {},
                download: undefined,
                stepStartedAt: now,
            };
        }
        case `bytes`:
            return said.total <= 0 ? state : { ...state, download: foldDownload(state, { done: Math.min(said.done, said.total), total: said.total }, now) };
        case `layer`:
            // Docker's own pull after ic's bytes means the download fetched ahead could not be used and the pull took over:
            // its layers are the progress now.
            return { ...state, layers: { ...state.layers, [said.id]: said.share }, download: undefined };
        default:
            return state;
    }
};

/** Fold one event of the run into the progress. Pure given `now`, so the whole model is testable. */
export const advance = <S extends SetupStep>(state: Progress<S>, event: ProgressEvent, now: number): Progress<S> => {
    if (event.kind === `exit`) {
        return { ...state, percent: event.ok ? 100 : state.percent, ended: event.ok ? `ok` : `failed` };
    }
    // A run announcing itself (and where its transcript is going) is not progress through the plan.
    if (event.kind !== `line`) {
        return state;
    }
    const next = heard(state, eventOf(event), now);
    return next === state ? state : { ...next, percent: Math.max(state.percent, percentOf(next, now)) };
};

/** The bar between events, so a long silent step still moves on its own clock. */
export const tick = <S extends SetupStep>(state: Progress<S>, now: number): Progress<S> =>
    state.ended === undefined ? { ...state, percent: Math.max(state.percent, percentOf(state, now)) } : state;

/** How one step of the plan stands: behind the run, the one under way, still to come, or never reached by a run that stopped. */
export type StepState = `done` | `running` | `waiting` | `stopped`;

export const stepStateOf = (state: Progress, at: number): StepState => {
    if (state.ended === `ok` || at < state.index) {
        return `done`;
    }
    // Unreached steps after a stopped run are neither done nor pending: marked `stopped`, so a failed install doesn't
    // look like it's still going.
    if (state.ended === `failed`) {
        return `stopped`;
    }
    return at > state.index ? `waiting` : `running`;
};

/** This step's share of the whole plan (0..1), so a bar can be drawn in the plan's own proportions. */
export const stepShare = (state: Progress, at: number): number => (state.plan[at]?.weight ?? 0) / Math.max(total(state.plan), 1);

/** The pull's bytes as a view reports them, while ic reports them. */
export interface DownloadFacts {
    readonly done: number;
    readonly total: number;
    /** Measured over the last minute; undefined until there is a minute's worth to say, or while nothing arrives. */
    readonly bytesPerSecond: number | undefined;
}

/** The pull's bytes while the run is still going and ic reports them. */
export const downloadOf = (state: Progress): DownloadFacts | undefined =>
    state.download === undefined || state.ended !== undefined
        ? undefined
        : { done: state.download.done, total: state.download.total, bytesPerSecond: downloadRate(state.download) };

// Pace is this machine's actual seconds-per-weight-unit so far; the estimate is remaining weight at that pace.
// Clamped near the nominal rate, since the first seconds of a run barely measure anything.
const NOMINAL_MS = 1000;
const paceOf = (state: Progress, now: number): number => {
    const consumed = ownShare(state) * total(state.plan);
    if (consumed <= 0) {
        return NOMINAL_MS;
    }
    const measured = (now - state.startedAt) / consumed;
    return Math.min(Math.max(measured, NOMINAL_MS * 0.4), NOMINAL_MS * 4);
};

// Milliseconds left in a pull whose bytes are coming in: the bytes still to come at the rate measured over the last
// minute, then Docker's load; undefined without a rate, and once the bytes are in (the load is then timed like any step).
const pullLeftMs = (state: Progress): number | undefined => {
    const download = state.download;
    const rate = downloadRate(download);
    if (download === undefined || rate === undefined || download.completeAt !== undefined) {
        return undefined;
    }
    return ((download.total - download.done) / rate) * 1000 + LOAD_SECONDS * 1000;
};

/** Milliseconds left: the pull's own bytes at their measured rate when it has them, and the weight still ahead at this
 * machine's pace so far for everything else. Undefined before anything started or once everything ended. */
export const remainingMsOf = (state: Progress, now: number): number | undefined => {
    // Nothing has started, or everything has: both are states where a countdown would be inventing a number.
    if (state.index < 0 || state.ended !== undefined) {
        return undefined;
    }
    const pull = pullLeftMs(state);
    if (pull === undefined) {
        return total(state.plan) * (1 - ownShare(state)) * paceOf(state, now);
    }
    const after = state.plan.slice(state.index + 1).reduce((sum, step) => sum + step.weight, 0);
    return pull + after * paceOf(state, now);
};
