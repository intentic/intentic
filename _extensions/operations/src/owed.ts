import type { Problem } from "./wire";

/* WHOSE MOVE A PROBLEM IS, the one rule the badge, the view, the Inbox and the agent's tool count by: the reader's, unless
   an agent is on it or it was hidden. */

export const agentOnIt = (problem: Problem): boolean => problem.agent?.stance === `working` || problem.agent?.stance === `waiting`;

export const owesReader = (problem: Problem): boolean => !problem.hidden && !agentOnIt(problem);

/** Whether an agent can be put on it now: none yet, or the last one is done with it and left the owner no step. */
export const fixFree = (problem: Problem): boolean =>
    problem.agent === undefined || (problem.agent.ownerStep === undefined && (problem.agent.stance === `ended` || problem.agent.stance === `landed`));
