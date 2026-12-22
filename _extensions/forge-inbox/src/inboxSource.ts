import type { InboxFinding, InboxFixPress, InboxMove, InboxSource } from "@intentic/extension-api";
import { host } from "./host";
import { t } from "./i18n.js";
import { agentAsked, owedOf, troubling } from "./owed";
import { post } from "./presses";
import { factOf, handleOf } from "./sections";
import { fixCardOf, fixRequestOf, polled, refreshPoll, snapshotQuery } from "./useInbox";
import { type FixResponse, type Item, routes } from "./wire";

/* THE BOARD'S ITEMS AS THE INBOX'S FINDINGS (2.81.0): each open issue and pull request in the Inbox's one row grammar,
   counted by the same rule the board's badge was (owed.ts), its row opening this board on it, its press the board's own
   agent press. What the board shows and the Inbox leaves out: items closed from here (nothing left to do) and pull
   requests whose failing run the Pipelines board shows, which the Inbox lists once, as CI. */

const moveOf = (item: Item): InboxMove => {
    if (owedOf(item) !== undefined) {
        return `you`;
    }
    return item.agent?.stance === `working` || item.agent?.stance === `waiting` ? `agent` : `others`;
};

// The reader's move or what it waits on, in the board's own words; the agent's chip says the rest.
const owesOf = (item: Item): string | undefined => {
    const fact = factOf(item);
    if (fact !== undefined) {
        return fact;
    }
    const owes = owedOf(item);
    return owes === `checks` ? t(`checks.failure`) : owes === `review` ? t(`section.review`) : undefined;
};

export const findingOf = (item: Item): InboxFinding => {
    const owes = owedOf(item);
    // Malware nobody is on is a breakage: the one forge finding louder than a warning.
    const breakage = item.kind === `malware` && (owes === `unowned` || owes === `handed-back`);
    return {
        id: item.id,
        facet: `forge`,
        title: item.title,
        where: item.repo,
        ref: handleOf(item),
        move: moveOf(item),
        owes: owesOf(item),
        severity: breakage ? `danger` : owes !== undefined && troubling(owes) ? `warning` : `info`,
        since: item.updatedAt,
        agent: item.agent === undefined ? undefined : { conversationId: item.agent.conversationId, stance: item.agent.stance, label: item.agent.label, hint: item.agent.hint },
        fix: agentAsked(item)
            ? {
                  label: item.kind === `pull` ? t(`row.review`) : t(`row.fix`),
                  role: `forge-fix`,
                  attempt: item.agent === undefined ? undefined : { summary: item.agent.label, continuable: item.agent.stance === `ended` },
                  loud: breakage || owes === `checks` || owes === `handed-back`,
              }
            : undefined,
    };
};

/** Which items are the Inbox's: every open one but those whose failing run is the Pipelines board's. */
export const findingsOf = (items: readonly Item[]): InboxFinding[] => items.filter((item) => item.lane !== `closed` && item.lane !== `pipelines`).map(findingOf);

const itemOf = (id: string): Item | undefined => polled.value?.find((item) => item.id === id);

export const forgeInboxSource = (): InboxSource => ({
    view: `forge-inbox`,
    findings: () => findingsOf(polled.value ?? []),
    // The board, scoped to the item's repository with its row open.
    open: (id) => {
        const api = host();
        const item = itemOf(id);
        api.navigate(api.links.extension(`forge-inbox`, undefined, { query: { repo: item?.repo, item: id } }));
    },
    fix: async (id: string, press: InboxFixPress): Promise<void> => {
        const api = host();
        const item = itemOf(id);
        if (item === undefined) {
            throw new Error(t(`view.pressFailed`));
        }
        const request = fixRequestOf(press.pick, api.models.agentRun(`forge-fix`), press.resume, press.booking);
        try {
            await api.chat.launchAgent(fixCardOf(item), () => post<FixResponse>(routes.item(item.id, `fix`), request));
        } finally {
            refreshPoll();
        }
    },
    warm: () => [snapshotQuery()],
});
