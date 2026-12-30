import type { Finding } from "./wire";

/* WHAT A FINDING OWES THE READER, the one rule the badge, the view's sections and the agent's tool all count by. Pipelines
   learned it the hard way: a tile that stays red over work an agent is already doing teaches the reader to stop looking.
   So a finding counts only when its next move is the reader's: nobody is on it, its agent stopped or handed it back,
   its agent waits on an answer or a review, its fix landed and only a press marks it fixed, or no commit fixes it and the
   step is the owner's. An agent working on it, or waiting on its allowance, needs nobody, and neither does a landed fix
   that PostHog sees for itself, until it has had the time to. Decisions, setup advice and alerts that
   are not firing are shown, never counted. */

export type Owed =
    // A fix nobody is on.
    | `unowned`
    // Its agent ended without a fix that holds.
    | `handed-back`
    // Its agent waits on the reader: a question, a plan, a permission.
    | `answer`
    // A fix is held on its agent's branch, waiting to be reviewed and landed.
    | `review`
    // The fix is in the workspace, and the finding stays until it is marked fixed; PostHog reopens it if it comes back.
    | `landed`
    // No commit fixes it: the owner's step, by PostHog's word or its agent's.
    | `step`;

const DAY_MS = 24 * 60 * 60_000;
// How long after a fix a health check may still find the same thing in traffic sent before it: PostHog's checks read the
// last seven days (its own remediation says the warning "clears about a week after the fix"), and run once a day. Inside it
// a check still raised is settling, past it the fix did not hold.
export const HEALTH_SETTLE_MS = 8 * DAY_MS;
// The findings PostHog takes back by itself, and how long it has to once a fix landed. An error or a report stays open until
// somebody marks it fixed.
const CLEARS_WITHIN_MS: Partial<Record<Finding["source"], number>> = { health: HEALTH_SETTLE_MS, alert: DAY_MS };

const fixLanded = ({ lane, agent }: Finding): boolean => lane === `fix` && agent?.stance === `landed` && agent.ownerStep === undefined;

/** A fix is in, and PostHog closes the finding by itself once it sees that: nobody owes anything meanwhile. */
export const clearing = (finding: Finding, now: number): boolean =>
    fixLanded(finding) && now - (finding.agent?.landedAt ?? 0) < (CLEARS_WITHIN_MS[finding.source] ?? 0);

/** Its fix landed long enough ago, and PostHog still finds it. */
export const stillFound = (finding: Finding, now: number): boolean => {
    if (!fixLanded(finding) || clearing(finding, now)) {
        return false;
    }
    return CLEARS_WITHIN_MS[finding.source] !== undefined || (finding.source === `error` && (finding.lastSeen ?? 0) > (finding.agent?.landedAt ?? 0) + DAY_MS);
};

export const isSnoozed = (finding: Finding, now: number): boolean => finding.snoozedUntil !== undefined && finding.snoozedUntil > now;

export const owedOf = (finding: Finding, now: number): Owed | undefined => {
    if (isSnoozed(finding, now)) {
        return undefined;
    }
    if (finding.lane === `step` || finding.agent?.ownerStep !== undefined) {
        return `step`;
    }
    if (finding.lane !== `fix`) {
        return undefined;
    }
    switch (finding.agent?.stance) {
        case undefined:
            return `unowned`;
        case `working`:
        case `waiting`:
            return undefined;
        case `needs-you`:
            return `answer`;
        case `ready`:
            return `review`;
        case `landed`:
            return clearing(finding, now) ? undefined : stillFound(finding, now) ? `handed-back` : `landed`;
        case `ended`:
            return `handed-back`;
    }
};

/** Whether the fix is on offer: no agent yet, or the last one ended or landed without the finding clearing. */
export const fixFree = (finding: Finding): boolean =>
    finding.actions.includes(`fix`) && finding.agent?.ownerStep === undefined && (finding.agent === undefined || finding.agent.stance === `ended` || finding.agent.stance === `landed`);

interface Attention {
    readonly owed: number;
    // Being fixed by an agent right now: shown beside the count, never in it.
    readonly handled: number;
    readonly tone: `danger` | `warning` | `info`;
}

/** The badge's reading: how many findings owe the reader, how many agents are on the rest, and how loud to be. Danger
 *  only for something critical nobody is on (or whose agent gave up); a warning for the rest of what is serious or the
 *  owner's own step; the resting tone otherwise. */
export const attentionOf = (findings: readonly Finding[], now: number): Attention => {
    let owed = 0;
    let handled = 0;
    let tone: Attention[`tone`] = `info`;
    for (const finding of findings) {
        const owes = owedOf(finding, now);
        if (owes === undefined) {
            handled += finding.lane === `fix` && finding.agent !== undefined && !isSnoozed(finding, now) && !clearing(finding, now) ? 1 : 0;
            continue;
        }
        owed += 1;
        if (finding.severity === `critical` && (owes === `unowned` || owes === `handed-back`)) {
            tone = `danger`;
        } else if (tone !== `danger` && (finding.severity !== `info` || owes === `step`)) {
            tone = `warning`;
        }
    }
    return { owed, handled, tone };
};
