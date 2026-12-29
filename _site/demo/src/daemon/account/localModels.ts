import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { LOCAL_DECISION_MODELS } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { type CapabilityStatus, type CapabilitySummary, LOCAL_MODEL_CODES, LOCAL_MODELS } from "@intentic/sandbox-contract/schemas/capabilities";
import { demoLocalModelFit } from "../../fixture/sandbox";
import { demoState } from "../../states";

// The models this sandbox runs itself, on a laptop that has downloaded none unless the address says otherwise
// (`?local=`): which are set up, what their status says in the daemon's own words (localmodel.handler.ts), and whose files
// are on the disk. A download here takes a few seconds and tells of itself as the real one does.

const asked = demoState(`local`);

const CODING = demoLocalModelFit().best!.model;
const DECIDER = LOCAL_DECISION_MODELS[0]!.id;
// The model an older sandbox fetched and nothing runs on.
const LEFT_OVER = LOCAL_MODELS.find(({ tier }) => tier === `instant`)!.id;

const weightsOf = (model: string): number => [...LOCAL_MODELS, ...LOCAL_DECISION_MODELS].find(({ id }) => id === model)?.weightsBytes ?? 0;
const gb = (bytes: number): string => (bytes / 1_000_000_000).toFixed(1);

const downloading = (model: string, share: number): CapabilityStatus => {
    const total = weightsOf(model);
    const received = Math.round(total * share);
    return { state: `pending`, settling: true, detail: `downloading the model: ${gb(received)} of ${gb(total)} GB`, progress: { received, total } };
};
const SERVING: CapabilityStatus = { state: `active`, detail: `serving` };
const ASLEEP: CapabilityStatus = { state: `inactive`, code: LOCAL_MODEL_CODES.asleep, detail: `unloaded while unused, starts again with the next message` };
const STOPPED: CapabilityStatus = { state: `error`, code: LOCAL_MODEL_CODES.stopped, detail: `llama-server not running, press Update to start it` };

const row = (id: string, model: string, status: CapabilityStatus): CapabilitySummary => ({
    id,
    kind: `localmodel`,
    status,
    config: model === DECIDER ? { model } : { model, context: `65536` },
    secrets: [],
});

// The states whose downloads the decision model has judged already (sends/filing.ts), so it is here.
const FILED_BY_ITS_OWN: ReadonlySet<string> = new Set([`trying`, `tried`, `filing`]);

/** The ones set up before this page was opened. */
export const demoLocalModels = (): CapabilitySummary[] => {
    switch (asked) {
        case `downloading`:
            return [row(`localmodel-coding`, CODING, downloading(CODING, 0.42)), row(`localmodel-decisions`, DECIDER, SERVING)];
        case `ready`:
            return [row(`localmodel-coding`, CODING, SERVING), row(`localmodel-decisions`, DECIDER, SERVING)];
        case `asleep`:
            return [row(`localmodel-coding`, CODING, ASLEEP), row(`localmodel-decisions`, DECIDER, SERVING)];
        case `failed`:
            return [row(`localmodel-coding`, CODING, STOPPED), row(`localmodel-decisions`, DECIDER, SERVING)];
        default:
            return FILED_BY_ITS_OWN.has(demoState(`downloads`) ?? ``) ? [row(`localmodel-decisions`, DECIDER, SERVING)] : [];
    }
};

const STEPS = 12;
const STEP_MS = 500;
/** A download as it goes, each step's status to `tell`; ends early once nobody holds the model any more. */
export const watchDemoDownload = (model: string, tell: (status: CapabilityStatus) => boolean): void => {
    let step = 0;
    const timer = setInterval(() => {
        step += 1;
        const held = tell(step < STEPS ? downloading(model, step / STEPS) : step === STEPS ? { state: `pending`, settling: true, detail: `loading the model` } : SERVING);
        if (!held || step > STEPS) {
            clearInterval(timer);
        }
    }, STEP_MS);
};
/** What a model just added says first. */
export const demoDownloadBegun = (model: string): CapabilityStatus => downloading(model, 0);

const deleted = new Set<string>();
export const deleteDemoWeights = (model: string): void => void deleted.add(model);

/** What this machine could run, over the rows that are set up now. */
export const demoFit = (rows: readonly CapabilitySummary[]): LocalModelFitResponse => {
    const onDisk = new Set(rows.filter(({ kind }) => kind === `localmodel`).map(({ config }) => String(config[`model`])));
    if (asked === `ready` && !deleted.has(LEFT_OVER)) {
        onDisk.add(LEFT_OVER);
    }
    const fit = demoLocalModelFit({ short: asked === `tight` });
    return {
        ...fit,
        options: fit.options.map((option) => ({ ...option, held: onDisk.has(option.model) })),
        decisions: (fit.decisions ?? []).map((option) => ({ ...option, held: onDisk.has(option.model) })),
    };
};

/** Whether the laptop has a model server of its own running. */
export const demoServesModels = asked !== `card`;
