import { eventOf, type IcEvent, type IcLine, sentenceOf, type UpdateStage } from "@intentic/sandbox-run/ic-events";
import { type ProgressStep, stepStart, stepWeight } from "../../../../components/progress/stagedSteps";
import { t } from "@intentic/ui/i18n";

// WHAT AN UPDATE OR A ROLLBACK IS DOING, READ OFF WHAT `ic` STREAMS. Unlike the checkout rebuild's log tail, a
// device op's stream arrives whole and in order, one line at a time, so this is a fold: each line moves the run on,
// and the moment a step's first line lands is the moment that step began. ic names the step a line is about (its
// `stage` events); one from before them is read by the words its sentences open with.

/** The three things `ic sandbox update` does, in the order it does them. A rollback skips the first. */
export type DeviceUpdateStage = UpdateStage;

/** The verbs drawn as steps: the ones that recreate a sandbox onto another image and take minutes doing it. */
export type StagedVerb = "update" | "rebuild" | "rollback";

// Words are getters, so each read says them in the language active at that moment.
const step = (key: DeviceUpdateStage, weight: number, says: DeviceUpdateStage | "build" = key): ProgressStep<DeviceUpdateStage> => ({
    key,
    get label() {
        return t(`sandbox.deviceUpdateStages.${says}Label`);
    },
    get note() {
        return t(`sandbox.deviceUpdateStages.${says}Note`);
    },
    weight,
});

// Weights are a real update's: the download is most of it, the read-only pre-flight and the backup are seconds to a
// minute, and the swap is the half-minute the sandbox is away plus its first answer. A rollback downloads nothing —
// its image is already on the machine — so its checks and its swap are the whole of it. A rebuild's first step, which ic
// calls by the same name, is building the approved recipe on the image already there.
const STEPS: Readonly<Record<StagedVerb, readonly ProgressStep<DeviceUpdateStage>[]>> = {
    update: [step(`download`, 0.6), step(`check`, 0.15), step(`swap`, 0.25)],
    rebuild: [step(`download`, 0.6, `build`), step(`check`, 0.15), step(`swap`, 0.25)],
    rollback: [step(`check`, 0.4), step(`swap`, 0.6)],
};

export const stagedSteps = (verb: StagedVerb): readonly ProgressStep<DeviceUpdateStage>[] => STEPS[verb];

export const isStagedVerb = (verb: string): verb is StagedVerb => Object.hasOwn(STEPS, verb);

const RANK: Record<DeviceUpdateStage, number> = { download: 0, check: 1, swap: 2 };

// AN ic THAT SENDS NO EVENTS (before 2026-12-21, on a machine that has not updated yet), told by its sentences. Nothing is
// added here for a new one: ic says its own stage.
// Each sentence that marks a step, by the words it opens with.
const MARKS: readonly (readonly [RegExp, DeviceUpdateStage])[] = [
    [
        /^(pulling |using the update prepared earlier|the prepared update no longer fits|.* has moved since the update was downloaded|building .* (from the approved overlay|the overlay's tooling)|using .*, the environment build|no approved environment recipe)/,
        `download`,
    ],
    [
        /^(pre-flighting |skipping the state-conversion pre-flight|backed up |applying the shape saved|rolling back to |.* is gone from this machine|.* is not on this machine any more)/,
        `check`,
    ],
    [
        /^(recreating the sandbox |the agents' turns this restart cuts|recreated without the local shortcut|waiting for the sandbox daemon|sandbox (updated|rolled back) to |the previous sandbox container was restored)/,
        `swap`,
    ],
];

// The sentences that end the run, whatever the stream does next: a sandbox already current, or one that came up.
const FINISHED = /^(sandbox (updated|rolled back) to |no newer sandbox image is available yet)/;

export interface DeviceUpdateRun {
    readonly verb: StagedVerb;
    readonly startedAt: number;
    readonly endedAt: number | undefined;
    /** How it ended: `severed` is an op on the sandbox serving this page, whose stream went down with it mid-swap. */
    readonly phase: "running" | "done" | "failed" | "severed";
    readonly stage: DeviceUpdateStage;
    readonly stageAt: Partial<Record<DeviceUpdateStage, number>>;
    /** The running step's latest sentence from `ic`, without its prefix. */
    readonly said: string | undefined;
    /** Docker's layers by id, true once pulled or already present: the one real fraction inside the download. */
    readonly layers: Readonly<Record<string, boolean>>;
    /** Docker has finished naming the layers and started moving one, so their count is a fraction worth drawing. */
    readonly moving: boolean;
    /** `ic` said the run reached its end, so a stream that drops after it lost nothing. */
    readonly finished: boolean;
    /** How far along, 0–1, never decreasing. */
    readonly fraction: number;
    readonly lines: readonly string[];
}

export const startUpdateRun = (verb: StagedVerb, at: number): DeviceUpdateRun => {
    const first = stagedSteps(verb)[0]!.key;
    return {
        verb,
        startedAt: at,
        endedAt: undefined,
        phase: `running`,
        stage: first,
        stageAt: { [first]: at },
        said: undefined,
        layers: {},
        moving: false,
        finished: false,
        fraction: 0,
        lines: [],
    };
};

/** The step a line is evidence of, or undefined for one that says nothing about where the run is. */
const stageOf = (line: IcLine, event: IcEvent | undefined, sentence: string | undefined): DeviceUpdateStage | undefined => {
    if (event?.event === `stage`) {
        return event.stage;
    }
    return line.event !== undefined || sentence === undefined ? undefined : MARKS.find(([pattern]) => pattern.test(sentence))?.[1];
};

const pulled = (layers: Readonly<Record<string, boolean>>): { done: number; total: number } => {
    const states = Object.values(layers);
    return { done: states.filter(Boolean).length, total: states.length };
};

const fractionOf = (run: Pick<DeviceUpdateRun, `verb` | `stage` | `layers` | `moving`>): number => {
    const steps = stagedSteps(run.verb);
    const { done, total } = pulled(run.layers);
    const within = run.stage === `download` && run.moving && total > 0 ? done / total : 0;
    return Math.min(1, stepStart(steps, run.stage) + stepWeight(steps, run.stage) * within);
};

/** Whether a line ends the run, whatever the stream does next. */
const ends = (line: IcLine, event: IcEvent | undefined, sentence: string | undefined): boolean =>
    line.event === undefined ? sentence !== undefined && FINISHED.test(sentence) : event?.event === `result`;

/** The pull after one more of docker's lines about a layer of it. */
const foldLayer = (
    { layers, moving }: DeviceUpdateRun,
    { id, share }: { readonly id: string; readonly share: number },
): Pick<DeviceUpdateRun, `layers` | `moving`> => ({
    layers: { ...layers, [id]: layers[id] === true || share === 1 },
    // Docker first says a line for every layer (to fetch, or already here), before any of them moves: until one says
    // more, the list is still being announced, and a count over it would leap ahead on the first layer already here.
    moving: moving || (share > 0 && (share < 1 || layers[id] !== undefined)),
});

/** One more line from the machine: where it moves the run, and what the running step says now. */
export const foldUpdateLine = (run: DeviceUpdateRun, line: IcLine, at: number): DeviceUpdateRun => {
    const steps = stagedSteps(run.verb);
    const lines = [...run.lines, line.text];
    const event = eventOf(line);
    const sentence = sentenceOf(event);
    const found = stageOf(line, event, sentence);
    // A step this verb does not have (a rollback that has to pull its image back) counts as its first.
    const stage = found === undefined ? undefined : steps.some((each) => each.key === found) ? found : steps[0]!.key;
    // A lower step after a higher one is the swap's own docker work or a health line, never the run going back.
    const advances = stage !== undefined && RANK[stage] > RANK[run.stage];
    const current = advances ? stage : run.stage;
    // Any of `ic`'s own sentences about the running step is its latest word, recognised or not ("another ic run is
    // working on it — waiting…"); one about an earlier step is not, and a step just begun has said nothing yet.
    const fresh = sentence !== undefined && (stage === undefined || stage === current);
    const said = fresh ? sentence : advances ? undefined : run.said;
    const next = {
        ...run,
        ...(event?.event === `layer` && current === `download` ? foldLayer(run, event) : {}),
        lines,
        stage: current,
        stageAt: advances && run.stageAt[current] === undefined ? { ...run.stageAt, [current]: at } : run.stageAt,
        said,
        finished: run.finished || ends(line, event, sentence),
    };
    return { ...next, fraction: Math.max(run.fraction, fractionOf(next)) };
};

/** The run ended: on the machine's last word, on a refusal, or on the stream going down with the sandbox it updated. */
export const settleUpdateRun = (run: DeviceUpdateRun, ok: boolean, severing: boolean, at: number): DeviceUpdateRun => {
    if (!ok) {
        return { ...run, phase: `failed`, endedAt: at };
    }
    // The connection went with the sandbox before `ic` could say it came up: the swap is under way, not known done.
    if (severing && !run.finished) {
        return { ...run, phase: `severed`, endedAt: at };
    }
    return { ...run, phase: `done`, endedAt: at, fraction: run.stage === stagedSteps(run.verb).at(-1)!.key ? 1 : run.fraction };
};

/** The run while its machine can say nothing more: the sandbox relaying it is the one being replaced, which is the last step. */
export const awayForSwap = (run: DeviceUpdateRun, at: number): DeviceUpdateRun => {
    if (run.phase !== `running` || run.stage === `swap`) {
        return run;
    }
    const next = { ...run, stage: `swap` as const, stageAt: { ...run.stageAt, swap: at }, said: undefined };
    return { ...next, fraction: Math.max(run.fraction, fractionOf(next)) };
};

/** What the running step is on, said for a reader: docker's layer count while it downloads, else `ic`'s sentence. */
export const updateDetail = (run: DeviceUpdateRun): string | undefined => {
    const { done, total } = pulled(run.layers);
    // Not while docker is still naming the layers: "1 of 5" over an empty bar would say it had started when it had not.
    if (run.stage === `download` && run.moving && total > 0) {
        return t(`sandbox.deviceUpdateStages.layersOf`, { done, total }, total);
    }
    return run.said;
};
