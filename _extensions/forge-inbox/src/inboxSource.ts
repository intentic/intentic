import type { InboxFinding, InboxFixPress, InboxMove, InboxSource } from "@intentic/extension-api";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { host } from "./host";
import { t } from "./i18n.js";
import { agentAsked, atWork, breakage, loudPress, owedOf, troubling } from "./owed";
import { post } from "./presses";
import { unwatched } from "./scanners";
import { factOf, handleOf, titleOf } from "./sections";
import { fixCardOf, fixRequestOf, polled, refreshPoll, snapshotQuery } from "./useInbox";
import { fixBase, type FixResponse, type Item, type RepoState, routes, type Snapshot } from "./wire";

/* THE BOARD'S ITEMS AS THE INBOX'S FINDINGS (2.81.0): each open issue and pull request in the Inbox's one row grammar,
   counted by the same rule the board's badge was (owed.ts), its row opening this board on it, its press the board's own
   agent press. What the board shows and the Inbox leaves out: items closed from here (nothing left to do) and pull
   requests whose failing run the Pipelines board shows, which the Inbox lists once, as CI. Beside them, one row for every
   repository whose dependencies nobody scans (scanners.ts), answered on the board. */

const moveOf = (item: Item): InboxMove => {
    if (owedOf(item) !== undefined) {
        return `you`;
    }
    return atWork(item) ? `agent` : `others`;
};

// The reader's move or what it waits on, in the board's own words; the agent's chip says the rest.
const owesOf = (item: Item): string | undefined => {
    const owes = owedOf(item);
    // A fix that is in: the step that makes the forge let go of the item, not only how far the fix has got.
    if (owes === `close` && item.fixedBy !== undefined) {
        return t(`describe.closeIt`, { sha: item.fixedBy.sha.slice(0, 7) });
    }
    if (owes === `ship`) {
        return item.alerts === undefined ? t(`describe.ship`) : t(`describe.shipAlerts`, { host: item.host === `gitlab` ? `GitLab` : `GitHub` });
    }
    const fact = factOf(item);
    if (fact !== undefined) {
        return fact;
    }
    return owes === `checks` ? t(`checks.failure`) : owes === `review` ? t(`section.review`) : undefined;
};

export const findingOf = (item: Item): InboxFinding => {
    const owes = owedOf(item);
    return {
        id: item.id,
        facet: `forge`,
        title: titleOf(item),
        where: item.repo,
        ref: handleOf(item),
        move: moveOf(item),
        owes: owesOf(item),
        severity: breakage(item) ? `danger` : owes !== undefined && troubling(owes) ? `warning` : `info`,
        // What waits for the next batch is dated by that (`owes`), not by the last.
        since: item.batchAt === undefined ? item.updatedAt : undefined,
        agent: item.agent === undefined ? undefined : { conversationId: item.agent.conversationId, stance: item.agent.stance, ...fixStanceWords(item.agent) },
        startsAs: item.agent === undefined ? fixBase(item.id) : undefined,
        fix: agentAsked(item)
            ? {
                  label: item.kind === `pull` ? t(`row.review`) : t(`row.fix`),
                  role: `forge-fix`,
                  attempt: item.agent === undefined ? undefined : { summary: fixStanceWords(item.agent).label, continuable: item.agent.stance === `ended` },
                  loud: loudPress(item),
              }
            : undefined,
    };
};

// The one question about repositories whose dependency alerts are off, no item of the board.
const UNWATCHED = `unwatched`;
const unwatchedFinding = (repos: readonly RepoState[]): InboxFinding[] =>
    repos.length === 0
        ? []
        : [{ id: UNWATCHED, facet: `forge`, title: t(`scanners.off`, { count: repos.length }, repos.length), where: repos.length === 1 ? repos[0]?.repo : undefined, move: `you`, severity: `info` }];

/** What is the Inbox's: every open item but those whose failing run is the Pipelines board's, and the repositories nobody
 *  scans. */
export const findingsOf = ({ items, repos }: Snapshot): InboxFinding[] => [
    ...items.filter((item) => item.lane !== `closed` && item.lane !== `pipelines`).map(findingOf),
    ...unwatchedFinding(unwatched(repos)),
];

const itemOf = (id: string): Item | undefined => polled.value?.items.find((item) => item.id === id);

export const forgeInboxSource = (): InboxSource => ({
    view: `forge-inbox`,
    findings: () => (polled.value === undefined ? [] : findingsOf(polled.value)),
    // The board, scoped to the item's repository with its row open; the question about scanners stands over it.
    open: (id) => {
        const api = host();
        if (id === UNWATCHED) {
            api.navigate(api.links.extension(`forge-inbox`));
            return;
        }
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
