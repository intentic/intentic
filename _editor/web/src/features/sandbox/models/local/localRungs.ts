import { localModelGb } from "@intentic/capability-catalog";
import type { LocalDecisionFit } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { CORE_MODEL_ROLES, jobAccepts } from "@intentic/sandbox-contract/models/model-roles";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IconName, StatusVariant } from "@intentic/ui";
import { formatFixed, formatMoney } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { roleLabel } from "../../../../models/jobs/jobWords";

// What a row of the local models lane says (LocalModelLane.vue): the state of one already taken, and everything on a
// decision model's, whose facts are its own: the jobs it does, how fast it answers here and the terms it comes under.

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

/** A decision model as a row of the lane: `taken` is the entry that already runs it, `room` the memory a model may take. */
export const deciderRung = (option: LocalDecisionFit, taken: CapabilitySummary | undefined, room: number | undefined) => ({
    key: option.model,
    model: option.model,
    // Served at its own window, never one the row was priced at.
    context: ``,
    best: false,
    label: option.label,
    fits: option.fits && option.fullSpeed !== false,
    jobs: DECIDED_JOBS.map((role) => ({ key: role.id, can: true, label: roleLabel(role) })),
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
