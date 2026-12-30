import type { Problem } from "./wire";

/* WHOSE MOVE A PROBLEM IS, the one rule the badge, the view, the Inbox and the agent's tool count by: the reader's, unless
   an agent is on it, its fix has just landed, or it was hidden. */

export const agentOnIt = (problem: Problem): boolean => problem.agent?.stance === `working` || problem.agent?.stance === `waiting`;

// How long a landed fix has to go live and be read as right. Still there after it, the problem is the reader's again.
const CLEARS_WITHIN_MS = 24 * 60 * 60_000;

const fixLanded = ({ agent }: Problem): boolean => agent?.stance === `landed` && agent.ownerStep === undefined;

/** A fix is in and the next good reading closes the problem: nobody owes anything meanwhile. */
export const clearing = (problem: Problem, now: number): boolean => fixLanded(problem) && now - (problem.agent?.landedAt ?? 0) < CLEARS_WITHIN_MS;

/** Its fix landed long enough ago, and it is still there. */
export const stillFailing = (problem: Problem, now: number): boolean => fixLanded(problem) && !clearing(problem, now);

export const owesReader = (problem: Problem, now: number): boolean => !problem.hidden && !agentOnIt(problem) && !clearing(problem, now);

/** Whether an agent can be put on it now: none yet, or the last one is done with it and left the owner no step. */
export const fixFree = (problem: Problem): boolean =>
    problem.agent === undefined || (problem.agent.ownerStep === undefined && (problem.agent.stance === `ended` || problem.agent.stance === `landed`));
