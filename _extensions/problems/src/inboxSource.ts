import type { InboxFinding, InboxSeverity, InboxSource } from "@intentic/extension-api";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { host } from "./host";
import { t } from "./i18n.js";
import { clearing, fixFree, isAway, isWatched, type Owed, owedOf, pressing, stepLeft } from "./owed";
import { agentSaid, inboxLineOf, outcomeOf, settledAtOf, shortOf, titleOf } from "./sections";
import { jobOf, launchFix, maintainer, polled, pressOn, refreshPoll, snapshotQuery } from "./useProblems";
import { type Finding, fixBase, type Watch } from "./wire";

/* THE FINDINGS AS THE INBOX'S: what owes the reader by the board's own rule (owed.ts), and what an agent is fixing, in the
   Inbox's one row grammar; a row opens this board on it, and its press is the board's own. What the board shows and the
   Inbox leaves out, since none of it is a problem to act on now: a decision to make on an experiment, PostHog's setup
   advice, an alert that is quiet, and anything put away. */

// The board's tile rule, per row: danger for something critical nobody is on (or whose agent gave up), a warning for
// the rest of what is serious and for the owner's own step, the resting tone otherwise.
const severityOf = (finding: Finding, owes: Owed | undefined): InboxSeverity => {
    if (pressing(finding, owes) || (finding.severity === `critical` && finding.cameBack === true)) {
        return `danger`;
    }
    return finding.severity !== `info` || owes === `step` ? `warning` : `info`;
};

// Marking fixed changes what PostHog holds, which the backend takes from a maintainer alone.
const mayMarkFixed = (finding: Finding): boolean => finding.actions.includes(`resolve`) && maintainer();

// Which places there are more than one of: a name told apart from nothing (the one feed's, often its card's id) is noise.
interface Several {
    readonly postHogs: boolean;
    readonly feeds: boolean;
}

const hostOf = (link: string | undefined): string | undefined => (link === undefined ? undefined : URL.parse(link)?.host);

// The site a check reads, or the feed or the PostHog connection that told it where there is another.
const whereOf = ({ source, connection, title, link }: Finding, { postHogs, feeds }: Several): string | undefined => {
    if (source === `check`) {
        return connection === title ? hostOf(link) : connection;
    }
    return (source === `feed` ? feeds : postHogs) ? connection : undefined;
};

const fixOf = (finding: Finding, owes: Owed | undefined, clears: boolean): InboxFinding["fix"] => {
    const role = jobOf(finding);
    if (stepLeft(finding) !== undefined && maintainer()) {
        return { label: t(`row.doStep`), role };
    }
    // Another agent on a fix that is in is the board's to offer.
    if (!fixFree(finding) || clears || owes === `landed`) {
        return undefined;
    }
    const { agent } = finding;
    return {
        label: isWatched(finding) ? t(`row.investigate`) : t(`row.fix`),
        role,
        attempt: agent === undefined ? undefined : { summary: fixStanceWords(agent).label, continuable: agent.stance === `ended` },
        loud: owes === `unowned` && finding.severity === `critical`,
    };
};

export const findingOf = (finding: Finding, now: number, several: Several = { postHogs: false, feeds: false }): InboxFinding => {
    const owes = owedOf(finding, now);
    const clears = clearing(finding, now);
    const outcome = outcomeOf(finding);
    const short = shortOf(finding);
    return {
        id: finding.id,
        facet: isWatched(finding) ? `operations` : `posthog`,
        title: titleOf(finding),
        short,
        where: whereOf(finding, several),
        // What PostHog calls such a thing, where its name does not show it.
        ref: isWatched(finding) || short !== undefined ? undefined : t(`source.${finding.source}`),
        move: owes !== undefined ? `you` : clears ? `others` : `agent`,
        // A step the agent named is the reader's move, in its words; otherwise the line the source's own words make.
        owes: outcome?.step ?? inboxLineOf(finding, now),
        outcome,
        severity: clears ? `info` : severityOf(finding, owes),
        // An experiment's line counts its days.
        since: settledAtOf(finding, now) ?? (finding.source === `experiment` ? undefined : finding.since),
        agent: agentSaid(finding, now),
        // One a check or a feed told is handed over by its own id (watches/reader.ts).
        startsAs: finding.agent !== undefined ? undefined : isWatched(finding) ? finding.id : fixBase(finding.id),
        clearing: clears ? true : undefined,
        done: owes === `landed` && mayMarkFixed(finding) ? { label: t(`row.resolve`) } : undefined,
        fix: fixOf(finding, owes, clears),
    };
};

/** Which findings are the Inbox's: what owes the reader, and a fix an agent is on. */
export const findingsOf = (findings: readonly Finding[], now: number, watches: readonly Pick<Watch, "kind">[] = []): InboxFinding[] => {
    const several: Several = {
        postHogs: new Set(findings.filter((finding) => !isWatched(finding)).map((finding) => finding.connection)).size > 1,
        feeds: watches.filter(({ kind }) => kind === `feed`).length > 1,
    };
    return findings
        .filter((finding) => !isAway(finding, now) && (owedOf(finding, now) !== undefined || (finding.lane === `fix` && finding.agent !== undefined)))
        .map((finding) => findingOf(finding, now, several));
};

const findingById = (id: string): Finding => {
    const finding = polled.value?.findings.find((each) => each.id === id);
    if (finding === undefined) {
        throw new Error(t(`view.gone`));
    }
    return finding;
};

export const problemsSource = (): InboxSource => ({
    view: `problems`,
    findings: () => findingsOf(polled.value?.findings ?? [], Date.now(), polled.value?.watches),
    // The board, with the finding's row open on its evidence.
    open: (id) => {
        const api = host();
        api.navigate(api.links.extension(`problems`, undefined, { query: { finding: id } }));
    },
    fix: async (id, press) => launchFix(findingById(id), press),
    done: async (id) => {
        try {
            await pressOn(findingById(id), `resolve`);
            // Off the list with the press: the next read waits its turn behind the page's other reads.
            polled.value = polled.value === undefined ? undefined : { ...polled.value, findings: polled.value.findings.filter((finding) => finding.id !== id) };
        } finally {
            refreshPoll();
        }
    },
    warm: () => [snapshotQuery()],
});
