import { localModelGb } from "@intentic/capability-catalog";
import type { LocalDecisionFit, LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { CORE_MODEL_ROLES, jobAccepts } from "@intentic/sandbox-contract/models/model-roles";
import { type CapabilitySummary, LOCAL_MODEL_CODES, LOCAL_MODEL_WINDOW_DEFAULT } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IconName } from "@intentic/ui";
import { formatFixed, formatMoney } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { LaneStep } from "../../../../components/hint/hintLanes";
import { roleLabel } from "../../../../models/jobs/jobWords";

// Which models the local models lane lists (LocalModelLane.vue), and what each row says. A row is a JOB this machine can do
// for free, not a file of weights: its name is the job, the model that does it is the line under it, and it stands in one
// of five ways (RungStage), each a word or two and at most one press.

/** Where a job stands: open to a press, on its way, able, put away until it is asked, or not started and why. */
export type RungStage =
    | { readonly kind: `offered` }
    | { readonly kind: `coming`; readonly percent: number | undefined }
    | { readonly kind: `ready` }
    | { readonly kind: `asleep` }
    // One that ran and stopped by itself has nothing to add: that it stopped is the whole of what is known.
    | { readonly kind: `failed`; readonly stopped: boolean; readonly why: string | undefined };

const rungStage = (entry: Pick<CapabilitySummary, "status"> | undefined): RungStage => {
    if (entry === undefined) {
        return { kind: `offered` };
    }
    const { state, code = ``, detail, settling, progress } = entry.status;
    if (state === `active`) {
        return { kind: `ready` };
    }
    if (state === `error`) {
        // The daemon's sentence speaks of its server and of a button on another page; the reasons it marks are said here instead.
        const stopped = code === LOCAL_MODEL_CODES.stopped;
        return { kind: `failed`, stopped, why: stopped ? undefined : code === LOCAL_MODEL_CODES.memory ? t(`connect.localModelLane.whyMemory`) : detail };
    }
    if (state === `inactive`) {
        return code === LOCAL_MODEL_CODES.asleep ? { kind: `asleep` } : { kind: `offered` };
    }
    // Pending with nothing under way waits for a press: another model took its place, or its download never began.
    return settling === true
        ? { kind: `coming`, percent: progress === undefined ? undefined : Math.floor((progress.received / progress.total) * 100) }
        : { kind: `offered` };
};

// The jobs that take a decision model, which are the whole of what one does here; drawn in its row's hint.
const DECIDED_JOBS = CORE_MODEL_ROLES.filter((role) => jobAccepts(role.id).includes(`decisions`));
export const decidedJobs = (): readonly LaneStep[] => DECIDED_JOBS.map((role) => ({ icon: role.icon satisfies IconName, text: roleLabel(role) }));

const licenceWords = ({ name, freeBelowUsd }: LocalDecisionFit[`licence`]): string =>
    freeBelowUsd === undefined ? name : t(`connect.localModelLane.freeBelow`, { revenue: formatMoney(freeBelowUsd, { compact: true }) });

type LocalModelOption = LocalModelFitResponse[`options`][number];

const CHAT_WINDOW = Number(LOCAL_MODEL_WINDOW_DEFAULT);

// The window an entry is served at: a rung of the card's, or a number of its own beside `custom`.
const servedWindow = ({ config }: CapabilitySummary): string => String((config[`context`] === `custom` ? config[`contextTokens`] : config[`context`]) ?? CHAT_WINDOW);

// What a taken model is short of when it is served under the window an agent turn needs: the memory missing from the room,
// or the setting alone where the room is not known or has it.
const chatShortfall = (option: LocalModelOption, room: number | undefined): string => {
    const needs = option.windows.find((entry) => entry.tokens === CHAT_WINDOW)?.totalBytes;
    return needs === undefined || room === undefined || needs <= room
        ? t(`connect.localModelLane.chatsNeedWindow`)
        : t(`connect.localModelLane.chatsNeedMemory`, { memory: localModelGb(needs - room) });
};

export interface LaneRung {
    readonly key: `coding` | `decisions`;
    readonly icon: IconName;
    /** The job, which names the row. */
    readonly job: string;
    readonly model: string;
    readonly label: string;
    /** The window it is served at; empty for a decision model, which has one of its own. */
    readonly context: string;
    /** Whether it can hold a chat, so its being ready ends in one. */
    readonly chats: boolean;
    readonly installed: CapabilitySummary | undefined;
    readonly stage: RungStage;
    /** Its weights are on this machine's disk already. */
    readonly held: boolean;
    readonly size: string;
    /** What it holds in memory while it runs, where that is known. */
    readonly memoryBytes: number | undefined;
    /** Why a chat cannot run on it as it is set up. */
    readonly tooSmall: string | undefined;
    /** How long one answer took on this machine, once it has run here. */
    readonly speed: string | undefined;
    readonly licence: { readonly url: string; readonly words: string } | undefined;
}

/** A model for coding as a row of the lane: `taken` is the entry that already runs it, `room` the memory a model may take. */
const codingRung = (option: LocalModelOption, context: string, taken: CapabilitySummary | undefined, room: number | undefined): LaneRung => {
    const chats = Number(context) >= CHAT_WINDOW;
    return {
        key: `coding`,
        icon: `comments`,
        job: t(`connect.localModelLane.chats`),
        model: option.model,
        label: option.label,
        context,
        chats,
        installed: taken,
        stage: rungStage(taken),
        held: option.held,
        size: localModelGb(option.weightsBytes),
        memoryBytes: option.windows.find((entry) => entry.tokens === Number(context))?.totalBytes,
        tooSmall: chats ? undefined : chatShortfall(option, room),
        speed: undefined,
        licence: undefined,
    };
};

/** A decision model as a row of the lane: `taken` is the entry that already runs it. */
const deciderRung = (option: LocalDecisionFit, taken: CapabilitySummary | undefined): LaneRung => ({
    key: `decisions`,
    icon: `fork`,
    job: t(`connect.localModelLane.quickDecisions`),
    model: option.model,
    label: option.label,
    context: ``,
    chats: false,
    installed: taken,
    stage: rungStage(taken),
    held: option.held,
    size: localModelGb(option.weightsBytes),
    memoryBytes: option.totalBytes,
    tooSmall: undefined,
    speed: option.decisionMs === undefined ? undefined : t(`connect.localModelLane.answersIn`, { seconds: formatFixed(Math.max(0.1, option.decisionMs / 1_000), 1) }),
    licence: { url: option.licence.url, words: licenceWords(option.licence) },
});

/**
 * The lane's rows: one model for coding, then one for decisions. A kind the reader has taken from shows what they took;
 * otherwise it shows the one recommended for this machine, or nothing where none has room.
 */
export const laneRungs = (
    fit: LocalModelFitResponse,
    installedFor: (model: string) => CapabilitySummary | undefined,
): { readonly coding: readonly LaneRung[]; readonly decisions: readonly LaneRung[] } => {
    const room = roomFor(fit);
    const work = fit.options.filter((option) => option.tier === `work`);
    const coding = work.flatMap((option) => {
        const taken = installedFor(option.model);
        return taken === undefined ? [] : [codingRung(option, servedWindow(taken), taken, room)];
    });
    // An older daemon also offers a model squeezed under an agent turn's window, which is none to code with.
    const best = fit.best !== undefined && Number(fit.best.context) >= CHAT_WINDOW ? fit.best : undefined;
    const recommended = work.find((option) => option.model === best?.model);
    const deciders = fit.decisions ?? [];
    const decisions = deciders.flatMap((option) => {
        const taken = installedFor(option.model);
        return taken === undefined ? [] : [deciderRung(option, taken)];
    });
    // The list's own order is the order of preference.
    const decider = deciders.find((option) => option.fits && option.fullSpeed !== false);
    return {
        coding: coding.length > 0 || recommended === undefined || best === undefined ? coding : [codingRung(recommended, best.context, undefined, room)],
        decisions: decisions.length > 0 || decider === undefined ? decisions : [deciderRung(decider, undefined)],
    };
};

/** The memory a model may take and still run at full speed (the sandbox's free memory, plus whatever its own local models
 *  hold now): what the recommendations were sized against. Zero from the daemon is unmeasurable, so nothing is said of it. */
export const roomFor = (fit: LocalModelFitResponse): number | undefined => (fit.fullSpeedBytes === undefined || fit.fullSpeedBytes === 0 ? undefined : fit.fullSpeedBytes);

/** The entry that runs these weights. Matched on the weights, never on the entry's id: two entries naming one model are not
 *  two models, they are one server slot with a loser, so the second is a dead row in the model picker. */
export const entryRunning = (entries: readonly CapabilitySummary[], model: string): CapabilitySummary | undefined =>
    entries.find((entry) => entry.kind === `localmodel` && entry.config[`model`] === model);
