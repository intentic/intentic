import type { InboxFinding, InboxFixPress, InboxSeverity, InboxSource } from "@intentic/extension-api";
import { host } from "./host";
import { t } from "./i18n.js";
import { isSnoozed, type Owed, owedOf } from "./owed";
import { descriptionOf, titleOf } from "./sections";
import { fixCardOf, fixRequestOf, polled, post, refreshPoll, snapshotQuery } from "./useHealth";
import { type Finding, type FixResponse, routes } from "./wire";

/* POSTHOG'S FINDINGS AS THE INBOX'S (2.81.0): what owes the reader by the board's own rule (owed.ts), and what an agent is
   fixing, in the Inbox's one row grammar; a row opens this board on it, and its press is the board's own fix. What the
   board shows and the Inbox leaves out, since none of it is a problem to act on now: a decision to make on an experiment,
   PostHog's setup advice, an alert that is quiet, and anything snoozed. */

// A source whose line already says when (an error's first sighting, an alert's firing, an experiment's days) gives no
// `since`, so the Inbox's line does not say it twice.
const TIMED: ReadonlySet<Finding[`source`]> = new Set([`error`, `alert`, `experiment`]);

// The board's tile rule, per row: danger for something critical nobody is on (or whose agent gave up), a warning for
// the rest of what is serious and for the owner's own step, the resting tone otherwise.
const severityOf = (finding: Finding, owes: Owed | undefined): InboxSeverity => {
    if (finding.severity === `critical` && (owes === `unowned` || owes === `handed-back` || finding.cameBack === true)) {
        return `danger`;
    }
    return finding.severity !== `info` || owes === `step` ? `warning` : `info`;
};

const fixFree = (finding: Finding): boolean =>
    finding.actions.includes(`fix`) && finding.agent?.ownerStep === undefined && (finding.agent === undefined || finding.agent.stance === `ended` || finding.agent.stance === `landed`);

// `many`: more than one PostHog connection has findings, so each row names its own, as the board's rows do.
export const findingOf = (finding: Finding, now: number, many = false): InboxFinding => {
    const owes = owedOf(finding, now);
    const agent = finding.agent;
    return {
        id: finding.id,
        facet: `posthog`,
        title: titleOf(finding),
        where: many ? finding.connection : undefined,
        ref: t(`source.${finding.source}`),
        move: owes === undefined ? `agent` : `you`,
        // A step the agent named is the reader's move, in its words; otherwise the line PostHog's numbers make.
        owes: agent?.ownerStep ?? descriptionOf(finding, now, false),
        severity: severityOf(finding, owes),
        since: TIMED.has(finding.source) ? undefined : finding.since,
        agent: agent === undefined ? undefined : { conversationId: agent.conversationId, stance: agent.ownerStep === undefined ? agent.stance : `needs-you`, label: agent.label, hint: agent.hint },
        fix: fixFree(finding)
            ? {
                  label: t(`row.fix`),
                  role: `product-health-fix`,
                  attempt: agent === undefined ? undefined : { summary: agent.label, continuable: agent.stance === `ended` },
                  loud: owes === `unowned` && finding.severity !== `info`,
              }
            : undefined,
    };
};

/** Which findings are the Inbox's: what owes the reader, and a fix an agent is on. */
export const findingsOf = (findings: readonly Finding[], now: number): InboxFinding[] => {
    const many = new Set(findings.map((finding) => finding.connection)).size > 1;
    return findings
        .filter((finding) => !isSnoozed(finding, now) && (owedOf(finding, now) !== undefined || (finding.lane === `fix` && finding.agent !== undefined)))
        .map((finding) => findingOf(finding, now, many));
};

const findingById = (id: string): Finding | undefined => polled.value?.find((finding) => finding.id === id);

export const productHealthSource = (): InboxSource => ({
    view: `product-health`,
    findings: () => findingsOf(polled.value ?? [], Date.now()),
    // The board, with the finding's row open on its evidence.
    open: (id) => {
        const api = host();
        api.navigate(api.links.extension(`product-health`, undefined, { query: { finding: id } }));
    },
    fix: async (id: string, press: InboxFixPress): Promise<void> => {
        const api = host();
        const finding = findingById(id);
        if (finding === undefined) {
            throw new Error(t(`view.pressFailed`));
        }
        const request = fixRequestOf(press.pick, api.models.agentRun(`product-health-fix`), press.resume, press.booking);
        try {
            await api.chat.launchAgent(fixCardOf(finding), () => post<FixResponse>(routes.finding(finding.id, `fix`), request));
        } finally {
            refreshPoll();
        }
    },
    warm: () => [snapshotQuery()],
});
