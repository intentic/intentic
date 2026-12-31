import type { Finding, FindingSource } from "./wire";

/* WHAT A FINDING OWES THE READER, the one rule the badge, the view's sections, the Inbox and the agent's tool all count by.
   Pipelines learned it the hard way: a tile that stays red over work an agent is already doing teaches the reader to stop
   looking. So a finding counts only when its next move is the reader's: nobody is on it, its agent stopped or handed it
   back, its agent waits on an answer or a review, its fix landed and only a press marks it fixed, or no commit fixes it
   and the step is the owner's. An agent working on it, or waiting on its allowance, needs nobody, and neither does a
   landed fix its source sees for itself, or one its agent found already in, until it has had the time to. Decisions, setup
   advice and alerts that are not firing are shown, never counted. */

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
// The findings that go by themselves, and how long each has to once a fix landed: to go live and be read as right. An error
// or a report stays open until somebody marks it fixed.
export const CLEARS_WITHIN_MS: Partial<Record<FindingSource, number>> = { health: HEALTH_SETTLE_MS, alert: DAY_MS, check: DAY_MS, feed: DAY_MS };

/** One a repository's check or a problem feed told, rather than PostHog: about what runs, not about the code. */
export const isWatched = ({ source }: Pick<Finding, "source">): boolean => source === `check` || source === `feed`;

const agentOnIt = ({ agent }: Finding): boolean => agent?.stance === `working` || agent?.stance === `waiting`;
const agentDone = ({ agent }: Finding): boolean => agent?.stance === `ended` || agent?.stance === `landed`;

/** Since when a fix is in (its agent's landed, or it found one already there), and until when its source has to see it,
 *  for a finding that goes by itself. */
export const settled = ({ source, lane, agent }: Finding): { readonly since: number; readonly by?: number | undefined } | undefined => {
    if (lane !== `fix` || agent === undefined || agent.ownerStep !== undefined) {
        return undefined;
    }
    const since = agent.stance === `landed` ? (agent.landedAt ?? 0) : agent.stance === `ended` ? agent.clears?.at : undefined;
    const within = CLEARS_WITHIN_MS[source];
    return since === undefined ? undefined : { since, by: agent.clears?.by ?? (within === undefined ? undefined : since + within) };
};

/** A fix is in, and the finding goes by itself once its source sees that: nobody owes anything meanwhile. */
export const clearing = (finding: Finding, now: number): boolean => now < (settled(finding)?.by ?? 0);

/** Its fix has been in long enough, and it is still found. */
export const stillFound = (finding: Finding, now: number): boolean => {
    const fix = settled(finding);
    if (fix === undefined || clearing(finding, now)) {
        return false;
    }
    return fix.by !== undefined || (finding.source === `error` && (finding.lastSeen ?? 0) > fix.since + DAY_MS);
};

/** Put away by the owner: for a week, or until it happens again. */
export const isAway = (finding: Finding, now: number): boolean => finding.hidden === true || (finding.snoozedUntil !== undefined && finding.snoozedUntil > now);

export const owedOf = (finding: Finding, now: number): Owed | undefined => {
    // An agent carrying on is asked nothing, whatever its turn before left.
    if (isAway(finding, now) || agentOnIt(finding)) {
        return undefined;
    }
    if (finding.lane === `step` || (agentDone(finding) && finding.agent?.ownerStep !== undefined)) {
        return `step`;
    }
    if (finding.lane !== `fix`) {
        return undefined;
    }
    if (settled(finding) !== undefined) {
        return clearing(finding, now) ? undefined : stillFound(finding, now) ? `handed-back` : `landed`;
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
            return `landed`;
        case `ended`:
            return `handed-back`;
    }
};

/** Whether the fix is on offer: no agent yet, or the last one ended or landed without the finding clearing. */
export const fixFree = (finding: Finding): boolean =>
    finding.actions.includes(`fix`) && finding.agent?.ownerStep === undefined && (finding.agent === undefined || agentDone(finding));

/** The step the reader can have an agent take: one its agent left, once that agent is done, or last time's while nobody has
 *  been on it this time. */
export const stepLeft = (finding: Finding): string | undefined => {
    if (!finding.actions.includes(`fix`)) {
        return undefined;
    }
    return finding.agent === undefined ? finding.before?.step : agentDone(finding) ? finding.agent.ownerStep : undefined;
};

/** Something critical whose move is the reader's to make first: nobody is on it, or whoever was came back without a fix. */
export const pressing = (finding: Finding, owes: Owed | undefined): boolean => finding.severity === `critical` && (owes === `unowned` || owes === `handed-back`);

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
            handled += finding.lane === `fix` && finding.agent !== undefined && !isAway(finding, now) && !clearing(finding, now) ? 1 : 0;
            continue;
        }
        owed += 1;
        if (pressing(finding, owes)) {
            tone = `danger`;
        } else if (tone !== `danger` && (finding.severity !== `info` || owes === `step`)) {
            tone = `warning`;
        }
    }
    return { owed, handled, tone };
};
