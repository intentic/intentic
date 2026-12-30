import { formatCount, formatDate, timeAgo } from "@intentic/extension-ui/format";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { t } from "./i18n.js";
import { clearing, isSnoozed, owedOf, settled, stillFound } from "./owed";
import type { Finding, FindingAgent } from "./wire";

/* HOW THE VIEW READS THE SNAPSHOT: which section a finding sits in, in the order they owe a decision, and the one line
   under its title. Pure, so the order that decides what a reader sees first is tested without a browser. */

export type SectionId = `fix` | `waiting` | `step` | `working` | `clearing` | `decide` | `setup` | `watch` | `snoozed`;

// Owed first (nobody on it, then the agent waiting on the reader, then the owner's own step), then what needs nobody.
const SECTION_ORDER: readonly SectionId[] = [`fix`, `waiting`, `step`, `working`, `clearing`, `decide`, `setup`, `watch`, `snoozed`];

const sectionOf = (finding: Finding, now: number): SectionId => {
    if (isSnoozed(finding, now)) {
        return `snoozed`;
    }
    const owes = owedOf(finding, now);
    if (owes === `unowned` || owes === `handed-back`) {
        return `fix`;
    }
    if (owes === `answer` || owes === `review` || owes === `landed`) {
        return `waiting`;
    }
    if (owes === `step`) {
        return `step`;
    }
    if (clearing(finding, now)) {
        return `clearing`;
    }
    return finding.lane === `fix` ? `working` : finding.lane === `step` ? `step` : finding.lane;
};

export interface Section {
    readonly id: SectionId;
    readonly findings: readonly Finding[];
}

export const sectionsOf = (findings: readonly Finding[], now: number): Section[] =>
    SECTION_ORDER.map((id) => ({ id, findings: findings.filter((finding) => sectionOf(finding, now) === id) })).filter((section) => section.findings.length > 0);

const DAY_MS = 24 * 60 * 60_000;

// What a row says under its title, by source: numbers PostHog measured where there are some, else its own sentence.
type Describer = (finding: Finding, now: number) => readonly (string | undefined)[];
const describers = {
    error: (finding, now) => [
        finding.impact?.occurrences === undefined ? undefined : t(`describe.times`, { count: formatCount(finding.impact.occurrences) }, finding.impact.occurrences),
        finding.impact?.users === undefined ? undefined : t(`describe.users`, { count: formatCount(finding.impact.users) }, finding.impact.users),
        finding.since === undefined ? undefined : t(`describe.since`, { when: timeAgo(finding.since, { now }) }),
    ],
    alert: (finding, now) => [
        finding.lane === `fix`
            ? finding.since === undefined
                ? t(`describe.firingNow`)
                : t(`describe.firing`, { when: timeAgo(finding.since, { now }) })
            : finding.lane === `setup`
              ? t(`describe.broken`)
              : t(`describe.quiet`),
        finding.summary === `` || finding.summary === finding.title ? undefined : finding.summary,
    ],
    health: (finding) => [finding.summary, finding.settlingUntil === undefined ? undefined : t(`describe.settling`, { when: formatDate(finding.settlingUntil) })],
    report: (finding) => [finding.summary],
    setup: () => [],
    experiment: (finding, now) => [finding.kind === `ended` ? t(`describe.ended`) : t(`describe.running`, { days: Math.floor((now - (finding.since ?? now)) / DAY_MS) })],
} satisfies Record<Finding[`source`], Describer>;

// Once a fix is in, the line says what takes the finding away in place of what PostHog measured before it.
const leavesOf = (finding: Finding, now: number): string | undefined => {
    if (clearing(finding, now)) {
        const by = finding.agent?.clears?.by;
        if (by !== undefined) {
            return t(`describe.clearsBy`, { when: formatDate(by) });
        }
        return finding.source === `alert` ? t(`describe.clearsAlert`) : t(`describe.clearsHealth`);
    }
    return owedOf(finding, now) === `landed` ? t(`describe.markFixed`) : undefined;
};

/** Since when the fix that line is about is in; undefined while the line is PostHog's own. */
export const settledAtOf = (finding: Finding, now: number): number | undefined => (leavesOf(finding, now) === undefined ? undefined : settled(finding)?.since);

/** The agent's chip: its stance, but for a step it left the owner, for word that nothing is left to do, and for a fix that did
 *  not hold. */
export const agentSaid = (finding: Finding, now: number): { readonly stance: FindingAgent["stance"]; readonly label: string; readonly hint: string } | undefined => {
    const { agent } = finding;
    if (agent === undefined) {
        return undefined;
    }
    if (stillFound(finding, now)) {
        const when = timeAgo(settled(finding)?.since ?? 0, { now });
        return { stance: `ended`, label: t(`describe.stillFound`), hint: agent.stance === `landed` ? t(`describe.stillFoundHint`, { when }) : t(`describe.didNotClear`, { when }) };
    }
    if (agent.stance !== `ended` && agent.stance !== `landed`) {
        return { stance: agent.stance, ...fixStanceWords(agent) };
    }
    if (agent.ownerStep !== undefined) {
        return { stance: `needs-you`, label: t(`section.step`), hint: `` };
    }
    return agent.stance === `ended` && settled(finding) !== undefined ? { stance: `waiting`, label: t(`describe.nothingToDo`), hint: `` } : { stance: agent.stance, ...fixStanceWords(agent) };
};

export const descriptionOf = (finding: Finding, now: number, otherConnection: boolean): string =>
    [
        ...[leavesOf(finding, now) ?? describers[finding.source](finding, now)].flat(),
        finding.snoozedUntil !== undefined && finding.snoozedUntil > now ? t(`describe.snoozedUntil`, { when: formatDate(finding.snoozedUntil) }) : undefined,
        otherConnection ? t(`describe.otherConnection`, { connection: finding.connection }) : undefined,
    ]
        .filter((part) => part !== undefined && part !== ``)
        .join(` · `);

// A setup recommendation's title in the reader's language, when this extension knows its type.
const SETUP_TYPES: ReadonlySet<string> = new Set([`alerts`, `source_maps`, `rate_limits`, `issue_summaries`, `long_running_issues`]);
export const titleOf = (finding: Finding): string => (finding.source === `setup` && SETUP_TYPES.has(finding.kind) ? t(`setup.${finding.kind}`) : finding.title);
