import type { InboxFinding, InboxFixPress, InboxSource } from "@intentic/extension-api";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { host } from "./host";
import { t } from "./i18n.js";
import { agentOnIt, fixFree } from "./owed";
import { fixCardOf, fixRequestOf, OPERATIONS_FIX, polled, post, refreshPoll, snapshotQuery } from "./useOperations";
import { type FixResponse, type Problem, routes } from "./wire";

/* THE OPEN PROBLEMS AS THE INBOX'S. A hidden one stays on the view alone. */

export const findingOf = (problem: Problem): InboxFinding => {
    const { agent } = problem;
    const onIt = agentOnIt(problem);
    return {
        id: problem.id,
        facet: `operations`,
        title: problem.title,
        where: problem.where === problem.title ? undefined : problem.where,
        move: onIt ? `agent` : `you`,
        owes: agent?.ownerStep ?? problem.detail.split(`\n`)[0],
        severity: problem.severity,
        since: problem.since,
        agent: agent === undefined ? undefined : { conversationId: agent.conversationId, stance: agent.ownerStep === undefined || onIt ? agent.stance : `needs-you`, ...fixStanceWords(agent) },
        fix: fixFree(problem)
            ? {
                  label: t(`row.fix`),
                  role: OPERATIONS_FIX,
                  attempt: agent === undefined ? undefined : { summary: fixStanceWords(agent).label, continuable: agent.stance === `ended` },
                  loud: problem.severity === `danger`,
              }
            : undefined,
    };
};

const shown = (): readonly Problem[] => (polled.value?.problems ?? []).filter((problem) => !problem.hidden);

export const operationsSource = (): InboxSource => ({
    view: `operations`,
    findings: () => shown().map(findingOf),
    open: (id) => {
        const api = host();
        api.navigate(api.links.extension(`operations`, undefined, { query: { problem: id } }));
    },
    fix: async (id: string, press: InboxFixPress): Promise<void> => {
        const api = host();
        const problem = shown().find((each) => each.id === id);
        if (problem === undefined) {
            throw new Error(t(`view.gone`));
        }
        const request = fixRequestOf(press.pick, api.models.agentRun(OPERATIONS_FIX), press.resume, press.booking);
        try {
            await api.chat.launchAgent(fixCardOf(problem), () => post<FixResponse>(routes.problem(id, `fix`), request));
        } finally {
            refreshPoll();
        }
    },
    warm: () => [snapshotQuery()],
});
