import { formatCount, formatDate, formatDayMonthTime, timeAgo } from "@intentic/extension-ui/format";
import { fixStanceWords } from "@intentic/extension-ui/tone";
import { type FixClosing, fixOutcomeOf } from "@intentic/sandbox-contract/state/fix-closing";
import { t } from "./i18n.js";
import { clearing, isAway, isWatched, owedOf, settled, stillFound } from "./owed";
import type { Finding, FindingAgent, FindingSource } from "./wire";

/* HOW THE VIEW AND THE INBOX READ A FINDING: which section it sits in, in the order they owe a decision, the line under its
   title and the chip of the agent on it. Pure, so the order that decides what a reader sees first is tested without a
   browser. */

export type SectionId = `fix` | `waiting` | `step` | `working` | `clearing` | `decide` | `setup` | `watched` | `away`;

// Owed first (nobody on it, then the agent waiting on the reader, then the owner's own step), then what needs nobody.
const SECTION_ORDER: readonly SectionId[] = [`fix`, `waiting`, `step`, `working`, `clearing`, `decide`, `setup`, `watched`, `away`];

const sectionOf = (finding: Finding, now: number): SectionId => {
    if (isAway(finding, now)) {
        return `away`;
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
    // A quiet alert is a thing that is watched, beside the checks and the feeds.
    return finding.lane === `watch` ? `watched` : finding.lane === `fix` || finding.lane === `step` ? `working` : finding.lane;
};

export interface Section {
    readonly id: SectionId;
    readonly findings: readonly Finding[];
}

export const sectionsOf = (findings: readonly Finding[], now: number): Section[] =>
    SECTION_ORDER.map((id) => ({ id, findings: findings.filter((finding) => sectionOf(finding, now) === id) })).filter((section) => section.findings.length > 0);

const DAY_MS = 24 * 60 * 60_000;

// What a row says under its title, by source: numbers PostHog measured where there are some, else what was said.
type Describer = (finding: Finding, now: number) => readonly (string | undefined)[];
const said: Describer = ({ summary }) => [summary];
// A check says the times it read as its service wrote them, which its agent's brief needs and a reader does not.
const INSTANT = /\d{4}-\d{2}-\d{2}T[\d:.]+Z/gu;
const readable = (text: string): string => text.replaceAll(INSTANT, (instant) => formatDayMonthTime(Date.parse(instant)));
const measured = ({ impact }: Finding): readonly (string | undefined)[] => [
    impact?.occurrences === undefined ? undefined : t(`describe.times`, { count: formatCount(impact.occurrences) }, impact.occurrences),
    impact?.users === undefined ? undefined : t(`describe.users`, { count: formatCount(impact.users) }, impact.users),
];
// PostHog opens what it says of a health issue with the issue's own title.
const unsaid = ({ title, summary }: Finding): string => (summary.startsWith(title) ? summary.slice(title.length).replace(/^[.:\s]+/u, ``) : summary);
const describers = {
    error: (finding, now) => [
        ...measured(finding),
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
    health: (finding) => [unsaid(finding), finding.settlingUntil === undefined ? undefined : t(`describe.settling`, { when: formatDate(finding.settlingUntil) })],
    report: said,
    setup: () => [],
    experiment: (finding, now) => [finding.kind === `ended` ? t(`describe.ended`) : t(`describe.running`, { days: Math.floor((now - (finding.since ?? now)) / DAY_MS) })],
    check: ({ summary }) => [readable(summary)],
    feed: said,
} satisfies Record<FindingSource, Describer>;

// Once a fix is in, the line says what takes the finding away in place of what was read before it.
const CLEARS: ReadonlySet<FindingSource> = new Set([`health`, `alert`, `check`, `feed`]);
const leavesOf = (finding: Finding, now: number): string | undefined => {
    if (!clearing(finding, now)) {
        return owedOf(finding, now) === `landed` ? t(`describe.markFixed`) : undefined;
    }
    const by = finding.agent?.clears?.by;
    return by !== undefined || !CLEARS.has(finding.source) ? t(`describe.clearsBy`, { when: formatDate(by ?? settled(finding)?.by ?? now) }) : t(`describe.clears.${finding.source}`);
};

const joined = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);

/** The line a finding is summed up in, wherever its row is. */
const descriptionOf = (finding: Finding, now: number): string => joined([leavesOf(finding, now) ?? describers[finding.source](finding, now)].flat());

// What the Inbox leaves out of that line: when it began, which its row dates, and that an alert is firing, which its short form says.
const undated = {
    error: measured,
    alert: ({ summary, title }) => [summary === title ? undefined : summary],
} satisfies Partial<Record<FindingSource, Describer>>;
const isUndated = (source: FindingSource): source is keyof typeof undated => Object.hasOwn(undated, source);

/** The line in the Inbox, whose row has the finding's age beside its title. */
export const inboxLineOf = (finding: Finding, now: number): string => {
    const leaves = leavesOf(finding, now);
    return leaves === undefined && isUndated(finding.source) ? joined(undated[finding.source](finding)) : descriptionOf(finding, now);
};

const OUTDATED_SDK = /^(.+ SDK) is outdated$/u;

/** What it is about and what is wrong with it, where its source's own fields say them apart. A report is titled in PostHog's
 *  words, and a check or an experiment nobody named for a list is left as it is. */
export const shortOf = (finding: Finding): { readonly subject: string; readonly detail?: string | undefined } | undefined => {
    const { source, title, summary, short } = finding;
    switch (source) {
        case `error`:
            return summary === `` || summary === title ? undefined : { subject: title, detail: summary };
        case `alert`:
            return { subject: title, detail: t(`describe.firingNow`) };
        case `health`: {
            const [, sdk] = OUTDATED_SDK.exec(title) ?? [];
            return sdk === undefined ? undefined : { subject: sdk, detail: t(`describe.short.outdated`) };
        }
        case `check`:
            return summary === `` ? undefined : { subject: title, detail: readable(summary) };
        case `feed`:
            return short;
        default:
            return undefined;
    }
};

/** What told it: a check or a feed by its name, PostHog, and which PostHog connection where there are several. */
const toldBy = (finding: Finding, many: boolean): string => {
    if (isWatched(finding)) {
        return finding.connection === finding.title ? t(`source.${finding.source}`) : finding.connection;
    }
    return many ? `PostHog ${finding.connection}` : `PostHog`;
};

/** The line on the board, whose rows come from every source: who told it, what it says, and until when it is put away. */
export const boardLineOf = (finding: Finding, now: number, many: boolean): string =>
    joined([
        toldBy(finding, many),
        descriptionOf(finding, now),
        isWatched(finding) && finding.since !== undefined && !clearing(finding, now) ? t(`describe.since`, { when: timeAgo(finding.since, { now }) }) : undefined,
        finding.snoozedUntil !== undefined && finding.snoozedUntil > now ? t(`describe.snoozedUntil`, { when: formatDate(finding.snoozedUntil) }) : undefined,
    ]);

/** Since when the fix that line is about is in; undefined while the line is the source's own. */
export const settledAtOf = (finding: Finding, now: number): number | undefined => (leavesOf(finding, now) === undefined ? undefined : settled(finding)?.since);

interface AgentSaid {
    readonly conversationId: string;
    readonly stance: FindingAgent["stance"];
    readonly label: string;
    readonly hint: string;
}

/** The agent's chip: its stance, but for a step it left the owner (this time, or the last), for word that nothing is left
 *  to do, and for a fix that did not hold. */
export const agentSaid = (finding: Finding, now: number): AgentSaid | undefined => {
    const { agent, before } = finding;
    if (agent === undefined) {
        return before === undefined ? undefined : { conversationId: before.conversationId, stance: `needs-you`, label: t(`describe.lastTime`), hint: t(`describe.stepBeforeHint`, { when: timeAgo(before.at, { now }) }) };
    }
    const { conversationId, stance } = agent;
    if (stillFound(finding, now)) {
        const when = timeAgo(settled(finding)?.since ?? 0, { now });
        return { conversationId, stance: `ended`, label: t(`describe.stillFound`), hint: stance === `landed` ? t(`describe.stillFoundHint`, { when }) : t(`describe.didNotClear`, { when }) };
    }
    if (stance !== `ended` && stance !== `landed`) {
        return { conversationId, stance, ...fixStanceWords(agent) };
    }
    if (agent.ownerStep !== undefined) {
        return { conversationId, stance: `needs-you`, label: t(`section.step`), hint: `` };
    }
    return stance === `ended` && settled(finding) !== undefined ? { conversationId, stance: `waiting`, label: t(`describe.nothingToDo`), hint: `` } : { conversationId, stance, ...fixStanceWords(agent) };
};

/** What its agent came to, when it is still here after it; last time's step while nobody has been on it. */
export const outcomeOf = ({ agent, before }: Finding): Pick<FixClosing, "step" | "why"> | undefined =>
    agent === undefined && before !== undefined ? { step: before.step, why: before.why } : fixOutcomeOf(agent);

// A setup recommendation's title in the reader's language, when this extension knows its type.
const SETUP_TYPES: ReadonlySet<string> = new Set([`alerts`, `source_maps`, `rate_limits`, `issue_summaries`, `long_running_issues`]);
export const titleOf = (finding: Finding): string => (finding.source === `setup` && SETUP_TYPES.has(finding.kind) ? t(`setup.${finding.kind}`) : finding.title);
