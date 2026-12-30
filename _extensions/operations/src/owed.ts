import type { Problem } from "./wire";

/* WHOSE MOVE A PROBLEM IS, the one rule the badge, the view, the Inbox and the agent's tool count by: the reader's, unless
   an agent is on it, its fix has just landed, its agent found that nothing is left to do, or it was hidden. */

export const agentOnIt = (problem: Problem): boolean => problem.agent?.stance === `working` || problem.agent?.stance === `waiting`;

// How long a landed fix has to go live and be read as right, and a problem to clear by itself when its agent named no day.
// Still there after it, the problem is the reader's again.
export const CLEARS_WITHIN_MS = 24 * 60 * 60_000;

/** Since when nothing is left but for the problem to clear, and until when it has: a fix landed, or its agent said so. */
export const settled = ({ agent }: Problem): { readonly since: number; readonly by: number } | undefined => {
    if (agent === undefined || agent.ownerStep !== undefined) {
        return undefined;
    }
    const since = agent.stance === `landed` ? (agent.landedAt ?? 0) : agent.stance === `ended` ? agent.clears?.at : undefined;
    return since === undefined ? undefined : { since, by: agent.clears?.by ?? since + CLEARS_WITHIN_MS };
};

/** The next good reading closes it: nobody owes anything meanwhile. */
export const clearing = (problem: Problem, now: number): boolean => now < (settled(problem)?.by ?? 0);

/** It had its time to clear, and it is still there. */
export const stillFailing = (problem: Problem, now: number): boolean => settled(problem) !== undefined && !clearing(problem, now);

export const owesReader = (problem: Problem, now: number): boolean => !problem.hidden && !agentOnIt(problem) && !clearing(problem, now);

/** Whether an agent can be put on it now: none yet, or the last one is done with it and left the owner no step. */
export const fixFree = (problem: Problem): boolean =>
    problem.agent === undefined || (problem.agent.ownerStep === undefined && (problem.agent.stance === `ended` || problem.agent.stance === `landed`));

/** The step the reader can have an agent take: one its agent left, once that agent is done, or last time's while nobody has
 *  been on it this time. */
export const stepLeft = ({ agent, before }: Problem): string | undefined =>
    agent === undefined ? before?.step : agent.stance === `ended` || agent.stance === `landed` ? agent.ownerStep : undefined;
