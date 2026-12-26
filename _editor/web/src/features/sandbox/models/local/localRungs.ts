import { localModelGb } from "@intentic/capability-catalog";
import type { LocalDecisionFit, LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { CORE_MODEL_ROLES, jobAccepts } from "@intentic/sandbox-contract/models/model-roles";
import { windowWord } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import { type CapabilitySummary, LOCAL_MODEL_WINDOW_DEFAULT } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IconName, StatusVariant } from "@intentic/ui";
import { formatFixed, formatMoney } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { roleLabel } from "../../../../models/jobs/jobWords";

// Which models the local models lane lists (LocalModelLane.vue), and what each row says: its state once taken, what it
// costs, and for a decision model the jobs it does, how fast it answers here and the terms it comes under.

type Entry = Pick<CapabilitySummary, "status">;

// A taken rung's state as a short word in a tag; the daemon's own sentence, where it has one worth reading, goes under
// the facts (rungDetail).
export const rungStatus = (entry: Entry): { variant: StatusVariant; label: string; icon?: IconName } => {
    const { state } = entry.status;
    if (state === `active`) {
        return { variant: `success`, label: t(`connect.localModelLane.ready`) };
    }
    // `inactive` cannot reach this lane (nothing here switches a model off), so it reads as the wait it most resembles.
    return state === `error`
        ? { variant: `danger`, label: t(`connect.localModelLane.statusFailed`) }
        : { variant: `info`, label: t(`ui.status.starting`), icon: `spinner` };
};

// A serving row's sentence ("<weights> · <window>") is already said by the rung's name and facts, so it gets no line.
// Anything else the daemon says (a pending step, a failure) is read whole.
export const rungDetail = (entry: Entry): { tone: `warning` | `danger` | `muted`; text: string } | undefined => {
    const { state, detail } = entry.status;
    if (detail === undefined || detail === `` || state === `active`) {
        return undefined;
    }
    return { tone: state === `error` ? `danger` : `muted`, text: detail };
};

// The lead dot, as every connection row in the panel draws one: grey on offer or on its way, green serving, red failed.
export const DOT: Record<CapabilitySummary[`status`][`state`], string> = {
    active: `bg-success`,
    error: `bg-danger`,
    pending: `bg-content/25`,
    inactive: `bg-content/25`,
};

export const DETAIL_TONE = { warning: `text-warning`, danger: `text-danger`, muted: `text-subtle` } as const;
export const DETAIL_ICON: Record<`warning` | `danger` | `muted`, IconName> = {
    warning: `exclamation-triangle`,
    danger: `exclamation-circle`,
    muted: `spinner`,
};

// The jobs that take a decision model, which are the whole of what one does here.
const DECIDED_JOBS = CORE_MODEL_ROLES.filter((role) => jobAccepts(role.id).includes(`decisions`));

const licenceWords = ({ name, freeBelowUsd }: LocalDecisionFit[`licence`]): string =>
    freeBelowUsd === undefined ? name : t(`connect.localModelLane.freeBelow`, { revenue: formatMoney(freeBelowUsd, { compact: true }) });

type LocalModelOption = LocalModelFitResponse[`options`][number];

const CHAT_WINDOW = Number(LOCAL_MODEL_WINDOW_DEFAULT);

// The window an entry is served at: a rung of the card's, or a number of its own beside `custom`.
const servedWindow = ({ config }: CapabilitySummary): string => String((config[`context`] === `custom` ? config[`contextTokens`] : config[`context`]) ?? CHAT_WINDOW);

// What a taken model is short of when it is served under the window an agent turn needs: the memory missing from the room,
// or the window alone where the room is not known or has it.
const chatShortfall = (option: LocalModelOption, room: number | undefined): string => {
    const window = windowWord(CHAT_WINDOW);
    const needs = option.windows.find((entry) => entry.tokens === CHAT_WINDOW)?.totalBytes;
    return needs === undefined || room === undefined || needs <= room
        ? t(`connect.localModelLane.chatsNeedWindow`, { window })
        : t(`connect.localModelLane.chatsNeedMemory`, { window, memory: localModelGb(needs - room) });
};

/** A model for coding as a row of the lane: `taken` is the entry that already runs it, `room` the memory a model may take. */
const codingRung = (option: LocalModelOption, context: string, taken: CapabilitySummary | undefined, room: number | undefined) => {
    const total = option.windows.find((entry) => entry.tokens === Number(context))?.totalBytes;
    const chats = Number(context) >= CHAT_WINDOW;
    return {
        key: `coding`,
        model: option.model,
        context,
        label: option.label,
        purpose: taken === undefined ? t(`connect.localModelLane.forCoding`) : t(`connect.localModelLane.coding`),
        jobs: [],
        chats,
        // Served, and too short a window for a turn: good for the helpers' jobs only.
        quickJobs: !chats,
        warn: chats ? undefined : chatShortfall(option, room),
        installed: taken,
        status: taken === undefined ? undefined : rungStatus(taken),
        detail: taken === undefined ? undefined : rungDetail(taken),
        costs: {
            memory: total === undefined ? undefined : localModelGb(total),
            share: total === undefined || room === undefined ? undefined : total / room,
            download: taken !== undefined || option.held ? undefined : localModelGb(option.weightsBytes),
        },
        speed: undefined,
        licence: undefined,
    };
};

/** A decision model as a row of the lane: `taken` is the entry that already runs it, `room` the memory a model may take. */
const deciderRung = (option: LocalDecisionFit, taken: CapabilitySummary | undefined, room: number | undefined) => ({
    key: `decisions`,
    model: option.model,
    // Served at its own window, never one the row was priced at.
    context: ``,
    label: option.label,
    purpose: taken === undefined ? t(`connect.localModelLane.forDecisions`) : t(`connect.localModelLane.decisions`),
    jobs: DECIDED_JOBS.map((role) => ({ key: role.id, label: roleLabel(role) })),
    chats: false,
    quickJobs: false,
    warn: undefined,
    installed: taken,
    status: taken === undefined ? undefined : rungStatus(taken),
    detail: taken === undefined ? undefined : rungDetail(taken),
    costs: {
        memory: localModelGb(option.totalBytes),
        share: room === undefined ? undefined : option.totalBytes / room,
        download: taken !== undefined || option.held ? undefined : localModelGb(option.weightsBytes),
    },
    // How long one answer took on this machine, once it has run here.
    speed: option.decisionMs === undefined ? undefined : t(`connect.localModelLane.answersIn`, { seconds: formatFixed(Math.max(0.1, option.decisionMs / 1_000), 1) }),
    licence: { url: option.licence.url, words: licenceWords(option.licence) },
});

export type LaneRung = ReturnType<typeof codingRung> | ReturnType<typeof deciderRung>;

/**
 * The lane's rows: one model for coding, then one for decisions. A kind the reader has taken from shows what they took;
 * otherwise it shows the one recommended for this machine, or nothing where none has room.
 */
export const laneRungs = (
    fit: LocalModelFitResponse,
    installedFor: (model: string) => CapabilitySummary | undefined,
    room: number | undefined,
): { readonly coding: readonly LaneRung[]; readonly decisions: readonly LaneRung[] } => {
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
        return taken === undefined ? [] : [deciderRung(option, taken, room)];
    });
    // The list's own order is the order of preference.
    const decider = deciders.find((option) => option.fits && option.fullSpeed !== false);
    return {
        coding: coding.length > 0 || recommended === undefined || best === undefined ? coding : [codingRung(recommended, best.context, undefined, room)],
        decisions: decisions.length > 0 || decider === undefined ? decisions : [deciderRung(decider, undefined, room)],
    };
};
