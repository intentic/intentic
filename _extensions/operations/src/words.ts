import { timeAgo } from "@intentic/extension-ui/format";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { t } from "./i18n.js";
import { agentOnIt, clearing, stillFailing } from "./owed";
import type { Problem, ProblemAgent } from "./wire";

/* WHAT A PROBLEM'S ROW SAYS, on this view and in the Inbox alike. */

/** The agent's chip: its stance, but for a step it left the owner and for a landed fix that did not hold. */
export const agentSaid = (problem: Problem, now: number): { readonly stance: ProblemAgent["stance"]; readonly label: string; readonly hint: string } | undefined => {
    const { agent } = problem;
    if (agent === undefined) {
        return undefined;
    }
    if (stillFailing(problem, now)) {
        return { stance: `ended`, label: t(`row.stillFailing`), hint: t(`row.stillFailingHint`, { when: timeAgo(agent.landedAt ?? 0, { now }) }) };
    }
    return { stance: agent.ownerStep === undefined || agentOnIt(problem) ? agent.stance : `needs-you`, ...fixStanceWords(agent) };
};

/** The line under its title: what takes it away once a fix is in, else what was read. */
export const lineOf = (problem: Problem, now: number): string | undefined =>
    clearing(problem, now) ? t(`row.clears.${problem.from}`) : problem.detail.split(`\n`)[0];

/** What that line is dated by: the fix, or the problem. */
export const datedOf = (problem: Problem, now: number): number => (clearing(problem, now) ? (problem.agent?.landedAt ?? problem.since) : problem.since);
