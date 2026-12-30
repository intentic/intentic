import type { InboxFinding, InboxFixPress, InboxSource } from "@intentic/extension-api";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { host } from "./host";
import { t } from "./i18n.js";
import { clearing, fixFree, owesReader, stepLeft } from "./owed";
import { fixCardOf, fixRequestOf, maintainer, OPERATIONS_FIX, polled, post, refreshPoll, snapshotQuery } from "./useOperations";
import { type FixResponse, type Problem, routes } from "./wire";
import { agentSaid, datedOf, lineOf, outcomeOf } from "./words";

/* THE OPEN PROBLEMS AS THE INBOX'S. A hidden one stays on the view alone. */

export const findingOf = (problem: Problem, now: number): InboxFinding => {
    const { agent } = problem;
    const said = agentSaid(problem, now);
    const clears = clearing(problem, now);
    const step = stepLeft(problem);
    const outcome = outcomeOf(problem);
    return {
        id: problem.id,
        facet: `operations`,
        title: problem.title,
        where: problem.where === problem.title ? undefined : problem.where,
        move: owesReader(problem, now) ? `you` : clears ? `others` : `agent`,
        owes: outcome?.step ?? lineOf(problem, now),
        outcome,
        severity: clears ? `info` : problem.severity,
        since: datedOf(problem, now),
        agent: said,
        clearing: clears ? true : undefined,
        // Looking into it again while its fix clears is the view's to offer.
        fix:
            step !== undefined && maintainer()
                ? { label: t(`row.doStep`), role: OPERATIONS_FIX }
                : fixFree(problem) && !clears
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
    findings: () => {
        const now = Date.now();
        return shown().map((problem) => findingOf(problem, now));
    },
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
        const request = { ...fixRequestOf(press.pick, api.models.agentRun(OPERATIONS_FIX), press.resume, press.booking), step: maintainer() ? stepLeft(problem) : undefined };
        try {
            await api.chat.launchAgent(fixCardOf(problem), () => post<FixResponse>(routes.problem(id, `fix`), request));
        } finally {
            refreshPoll();
        }
    },
    warm: () => [snapshotQuery()],
});
