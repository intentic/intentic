import { formatDate, timeAgo } from "@intentic/extension-ui/format";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { t } from "./i18n.js";
import { type FixClosing, fixOutcomeOf } from "@intentic/sandbox-contract/state/fix-closing";
import { agentOnIt, clearing, settled, stillFailing } from "./owed";
import type { Problem, ProblemAgent } from "./wire";

/* WHAT A PROBLEM'S ROW SAYS, on this view and in the Inbox alike. */

interface Said {
    readonly conversationId: string;
    readonly stance: ProblemAgent["stance"];
    readonly label: string;
    readonly hint: string;
}

/** The agent's chip: its stance, but for a step it left the owner (this time, or the last), for word that nothing is left to
 *  do, and for a problem that had its time to clear and did not. */
export const agentSaid = (problem: Problem, now: number): Said | undefined => {
    const { agent, before } = problem;
    if (agent === undefined) {
        return before === undefined ? undefined : { conversationId: before.conversationId, stance: `needs-you`, label: t(`row.lastTime`), hint: t(`row.stepBeforeHint`, { when: timeAgo(before.at, { now }) }) };
    }
    const { conversationId, stance } = agent;
    if (stillFailing(problem, now)) {
        const when = timeAgo(settled(problem)?.since ?? 0, { now });
        return { conversationId, stance: `ended`, label: t(`row.stillFailing`), hint: stance === `landed` ? t(`row.stillFailingHint`, { when }) : t(`row.didNotClear`, { when }) };
    }
    if (agentOnIt(problem)) {
        return { conversationId, stance, ...fixStanceWords(agent) };
    }
    if (agent.ownerStep !== undefined) {
        return { conversationId, stance: `needs-you`, label: t(`row.ownerStep`), hint: `` };
    }
    return clearing(problem, now) && stance === `ended` ? { conversationId, stance: `waiting`, label: t(`row.nothingToDo`), hint: `` } : { conversationId, stance, ...fixStanceWords(agent) };
};

/** What its agent came to, when it is still here after it; last time's step while nobody has been on it. */
export const outcomeOf = ({ agent, before }: Problem): Pick<FixClosing, "step" | "why"> | undefined =>
    agent === undefined && before !== undefined ? { step: before.step, why: before.why } : fixOutcomeOf(agent);

/** The line under its title: what takes it away once nothing is left to do, else what was read. */
export const lineOf = (problem: Problem, now: number): string | undefined => {
    if (!clearing(problem, now)) {
        return problem.detail.split(`\n`)[0];
    }
    const by = problem.agent?.clears?.by;
    return by === undefined ? t(`row.clears.${problem.from}`) : t(`row.clearsBy`, { when: formatDate(by) });
};

/** What that line is dated by: the fix, or the problem. */
export const datedOf = (problem: Problem, now: number): number => (clearing(problem, now) ? (settled(problem)?.since ?? problem.since) : problem.since);
