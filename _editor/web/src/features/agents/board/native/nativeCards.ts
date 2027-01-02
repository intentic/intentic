import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import type { BacklogItem, BacklogSummary } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Findings } from "@intentic/sandbox-contract/schemas/findings";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { formatAge, formatMoney } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { type IconName, ICONS } from "@intentic/ui/icons";
import type { NativeMark } from "../../../../app/environments/nativeApp";
import type { LiveCard, LiveCardRow, LivePress } from "../../../../app/environments/nativeCardPresses";
import { liveSessions } from "../../../../models/conversations/run/chatRun";
import { leftOf } from "../../../../models/fleet/batches/backlogStanding";
import { DRAFTS_AT_REST, findingDraft, itemDraft, type ScheduledRun, type UpcomingDraft } from "../../../../models/fleet/batches/upcoming";
import type { AgentLaunch } from "../../../../models/fleet/launches/agentLaunches";
import { laneOfRun, runningTitles, spentOn } from "../../../../models/fleet/useWorkflowRuns";
import { AHEAD, type AnsweredRow, SETTLED } from "../../../asks/answeredAsks";
import type { BoardAsk } from "../../../asks/boardAsks";
import { FACET_ICONS } from "../../../inbox/inboxFacets";
import { findingLine, findingWords } from "../../../inbox/findingWords";
import type { InboxRow } from "../../../inbox/inboxSources";
import { heldLine, heldPayload, heldTitle } from "../cards/heldWakeWords";

/* THE BOARD'S CARDS THAT ARE NO AGENT'S, AS THE ANDROID APP DRAWS THEM. The app draws its own board from the roster, which
   holds none of these (what a person is asked, the lists, tonight's findings, the booked runs). Each card of LaneBatches.vue, HeldWakeCard, WorkflowRunCard and LaunchCard has its
   projection here, in the words the card itself says, so a card is worded and ordered once; the app holds no rule of any
   and draws whatever it is told, one it has never heard of included. A press comes back by its id (nativeCardPresses.ts).
   What a card opens to is the web's own card on a page of its own (BoardCardScreen.vue). Pure: no store, no Vue. */

const mark = (icon: IconName, tone?: NativeMark[`tone`]): NativeMark => ({ glyph: ICONS[icon], ...(tone === undefined ? {} : { tone }) });
const SPINS: NativeMark = { tone: `primary`, spin: true };

/** A key given a value is written; one left undefined is not, so two tellings of the same card are the same words. */
const said = <K extends string, V>(key: K, value: V | undefined): { readonly [P in K]?: V } =>
    value === undefined || value === `` ? {} : ({ [key]: value } as { readonly [P in K]?: V });
const joined = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);

/** The most rows of one card that cross to the app; the rest are read on the card's own page. */
export const ROWS_TOLD = 60;
const listed = (rows: readonly LiveCardRow[], all: number): Pick<LiveCard, `rows` | `rest` | `beyond`> => ({
    rows: rows.slice(0, ROWS_TOLD),
    rest: DRAFTS_AT_REST,
    ...(all > Math.min(rows.length, ROWS_TOLD) ? { beyond: all - Math.min(rows.length, ROWS_TOLD) } : {}),
});

/** Where a card opens alone, by its own id (`boardCard` of app-routes), or a row of it. */
export type CardPage = (card: string, row?: string) => string;

export const heldCard = (entry: AutomationApproval, now: number, release: (verb: `approve` | `reject`) => void, page: CardPage): LiveCard => ({
    id: `held:${entry.id}`,
    lane: `attention`,
    at: `over`,
    mark: mark(`pause`, `warning`),
    title: heldTitle(entry),
    end: t(`agents.heldWakeCard.held`),
    loud: `warning`,
    says: heldLine(entry, now),
    ...said(`note`, heldPayload(entry)),
    presses: [
        { id: `reject`, label: t(`agents.heldWakeCard.reject`), danger: true, run: () => release(`reject`) },
        { id: `approve`, label: t(`ui.action.approve`), main: true, run: () => release(`approve`) },
    ],
    path: page(`held:${entry.id}`),
});

export interface RunPresses {
    readonly stop: () => void;
    readonly archive: () => void;
}
const RUN_TONES: Record<WorkflowRun[`state`], NativeMark[`tone`]> = { running: `primary`, done: `success`, failed: `danger`, stopped: undefined, overspent: `warning`, error: `danger` };

export const runCard = (run: WorkflowRun, { needsYou, stopping, path }: { readonly needsYou: boolean; readonly stopping: boolean; readonly path: string }, presses: RunPresses): LiveCard => {
    const spent = spentOn(run);
    const running = run.state === `running`;
    const doing = runningTitles(run).join(` · `);
    return {
        id: `run:${run.runId}`,
        lane: laneOfRun(run, needsYou),
        at: `over`,
        mark: mark(`sitemap`, RUN_TONES[run.state]),
        title: run.workflow.name,
        ...(needsYou ? { end: t(`agents.workflowRunCard.needs`), loud: `warning` as const } : {}),
        says: joined([
            running ? t(`agents.workflowRunCard.live`, { count: liveSessions(run).length }) : run.state,
            t(`agents.workflowRunCard.steps`, { done: run.steps.filter(({ state }) => state === `done`).length, count: run.steps.length }),
            spent > 0 ? formatMoney(spent) : undefined,
            formatAge(run.startedAt),
        ]),
        ...said(`note`, doing === `` ? run.detail : doing),
        presses: [
            running
                ? { id: `stop`, label: t(`agents.workflowRunCard.stop`), danger: true, run: presses.stop }
                : { id: `archive`, label: t(`agents.workflowRunCard.archive`), run: presses.archive },
        ],
        ...(stopping ? { busy: true as const } : {}),
        path,
    };
};

export const launchCard = (launch: AgentLaunch, dismiss: () => void): LiveCard => ({
    id: `launch:${launch.key}`,
    lane: `active`,
    at: `over`,
    mark: launch.failure === undefined ? SPINS : mark(`exclamation-circle`, `danger`),
    title: launch.title,
    ...(launch.failure === undefined
        ? { says: launch.conversationId === undefined ? (launch.note ?? t(`agents.launchCard.waiting`)) : t(`agents.launchCard.opening`) }
        : { end: t(`agents.launchCard.notStarted`), loud: `danger` as const, failure: launch.failure, presses: [{ id: `dismiss`, label: t(`ui.action.dismiss`), run: dismiss }] }),
});

const ITEM_MARKS: Partial<Record<BacklogItem[`state`], NativeMark>> = {
    working: { tone: `primary` },
    done: mark(`check`, `success`),
    nothing: mark(`minus`),
    ask: mark(`question-circle`, `warning`),
};
const draftRow = ({ id, title, from }: UpcomingDraft, end?: string): LiveCardRow => ({ id, title, ...said(`says`, from), ...said(`end`, end) });

/** A list worked through in batches: under way under Active's agents and above Up next with its lines shut behind one press (rest 0), waiting for its hour in Up next. */
export const backlogCard = (backlog: BacklogSummary, { words, underWay, next }: { readonly words: string; readonly underWay: boolean; readonly next: readonly BacklogItem[] }, page: CardPage): LiveCard => {
    const { counts } = backlog;
    const left = leftOf(backlog);
    const id = `list:${backlog.id}`;
    return {
        id,
        lane: `active`,
        at: underWay ? `under` : `next`,
        mark: underWay ? SPINS : mark(`list-check`),
        title: backlog.title,
        end: words,
        ...(underWay
            ? {
                  says: joined([
                      counts.done > 0 ? t(`agents.batches.done`, { count: counts.done }) : undefined,
                      counts.ask > 0 ? t(`agents.batches.ask`, { count: counts.ask }, counts.ask) : undefined,
                      left + counts.working > 0 ? t(`agents.batches.left`, { count: left + counts.working }) : undefined,
                  ]),
                  rows: backlog.batchNow.map((item) => ({ ...draftRow(itemDraft(item)), mark: ITEM_MARKS[item.state] ?? {} })),
                  rest: 0,
              }
            : listed(next.map((item) => draftRow(itemDraft(item))), left)),
        ...said(`note`, backlog.trouble),
        path: page(id),
    };
};

/** What a list's agent asks, each with a yes and a no of its own, or one press for them all. */
export const backlogAskCard = (backlog: BacklogSummary, asks: readonly BacklogItem[], answer: ((items: readonly string[], go: boolean) => void) | undefined, page: CardPage): LiveCard => {
    const id = `list-asks:${backlog.id}`;
    const all = asks.map((item) => item.id);
    const both = (items: readonly string[], labels: { readonly no: string; readonly yes: string }): readonly LivePress[] =>
        answer === undefined || items.length === 0
            ? []
            : [
                  { id: `leave`, label: labels.no, run: () => answer(items, false) },
                  { id: `do`, label: labels.yes, main: true, run: () => answer(items, true) },
              ];
    const one = { no: t(`ui.action.leave`), yes: t(`agents.batches.doIt`) };
    return {
        id,
        lane: `attention`,
        at: `under`,
        mark: mark(`question-circle`, `warning`),
        title: backlog.title,
        end: t(`agents.batches.ask`, { count: backlog.counts.ask }, backlog.counts.ask),
        loud: `warning`,
        ...listed(
            asks.map((item) => ({ id: item.id, title: item.title, mark: {}, ...said(`note`, item.note), ...(asks.length > 1 ? { presses: both([item.id], one) } : {}) })),
            backlog.counts.ask,
        ),
        presses: both(all, asks.length === 1 ? one : { no: t(`agents.batches.leaveAll`), yes: t(`agents.batches.doAll`) }),
        path: page(id),
    };
};

/** Tonight's agents: what they start on, and when. */
export const TONIGHT = `tonight`;
export const tonightCard = ({ waiting, nextAt }: Findings, goesAt: (at: number) => string, page: CardPage): LiveCard => {
    const starting = waiting.filter(({ left }) => !left);
    return {
        id: TONIGHT,
        lane: `active`,
        at: `next`,
        mark: mark(`moon`),
        title: t(`agents.batches.findingsCount`, { count: starting.length }, starting.length),
        end: starting.length === 0 ? t(`agents.batches.allLeftOut`) : nextAt === undefined ? t(`agents.batches.soon`) : goesAt(nextAt),
        ...listed(starting.map((one) => draftRow(findingDraft(one), formatAge(one.since))), waiting.length),
        path: page(TONIGHT),
    };
};

/** The runs automations have booked. */
export const SCHEDULED = `scheduled`;
export const scheduledCard = (runs: readonly ScheduledRun[], goes: (run: ScheduledRun) => string, goesAt: (at: number) => string, page: CardPage): LiveCard => ({
    id: SCHEDULED,
    lane: `active`,
    at: `next`,
    mark: mark(`automations`),
    title: t(`agents.batches.scheduledCount`, { count: runs.length }, runs.length),
    ...said(`end`, runs[0] === undefined ? undefined : goesAt(runs[0].at)),
    ...listed(runs.map((run) => draftRow(run, goes(run))), runs.length),
    path: page(SCHEDULED),
});

// Each line opens that one on the card's own page, where it is changed, held back or read.
const answeredRow = ({ key, ask, icon }: AnsweredRow, end: string | undefined, id: string, page: CardPage): LiveCardRow => ({
    id: key,
    title: ask.title,
    mark: mark(icon),
    ...said(`end`, ask.says ?? end),
    path: page(id, key),
});

/** What a person said yes to and is still to happen. */
export const aheadCard = (rows: readonly AnsweredRow[], goesAt: (at: number) => string, page: CardPage): LiveCard => {
    const [first] = rows;
    return {
        id: AHEAD,
        lane: `active`,
        at: `next`,
        mark: mark(`approvals`),
        title: t(`agents.batches.aheadCount`, { count: rows.length }, rows.length),
        ...said(`end`, first === undefined ? undefined : (first.ask.says ?? goesAt(first.ask.at ?? 0))),
        ...listed(rows.map((row) => answeredRow(row, goesAt(row.ask.at ?? 0), AHEAD, page)), rows.length),
        path: page(AHEAD),
    };
};

/** What was done on a person's yes, at Finished's foot: shut until a press shows it, as the web's panel of it starts folded. */
export const settledCard = (rows: readonly AnsweredRow[], now: number, page: CardPage): LiveCard => ({
    id: SETTLED,
    lane: `finished`,
    at: `under`,
    mark: mark(`approvals`),
    title: t(`agents.activeGroups.settled`),
    end: String(rows.length),
    ...listed(rows.map((row) => answeredRow(row, row.ask.at === undefined ? undefined : formatAge(row.ask.at, now), SETTLED, page)), rows.length),
    rest: 0,
    path: page(SETTLED),
});

export interface FindingPressed {
    readonly busy: boolean;
    readonly failure?: string | undefined;
}
const SEVERITY: Record<InboxRow[`finding`][`severity`], NativeMark[`tone`]> = { danger: `danger`, warning: `warning`, info: undefined };

/** A first run's checklist: no card of the board's, but a page of its own like theirs (shell/rail/phone/NativeShellFeed.vue). */
export const GETTING_STARTED = `getting-started`;

interface FindingsHost {
    readonly now: number;
    readonly inbox: string;
    readonly pressed: (row: InboxRow) => FindingPressed;
    readonly fix: (row: InboxRow) => void;
    readonly finish: (row: InboxRow) => void;
}
const findingsCard = (id: string, rows: readonly InboxRow[], host: FindingsHost, page: CardPage) => ({
    id,
    lane: `attention` as const,
    at: `under` as const,
    end: t(`agents.batches.findingsCount`, { count: rows.length }, rows.length),
    ...listed(
        rows.map((row) => {
            const { finding, source, key } = row;
            const { busy, failure } = host.pressed(row);
            const words = findingWords(finding);
            return {
                id: key,
                title: words.title,
                short: words.short ?? { subject: finding.title },
                mark: mark(FACET_ICONS[finding.facet], SEVERITY[finding.severity]),
                ...said(`says`, findingLine(words)),
                ...said(`end`, finding.since === undefined ? undefined : formatAge(finding.since, host.now)),
                path: page(id, key),
                presses: [
                    ...(source.done === undefined || finding.done === undefined ? [] : [{ id: `done`, label: finding.done.label, run: () => host.finish(row) }]),
                    ...(source.fix === undefined || finding.fix === undefined ? [] : [{ id: `fix`, label: finding.fix.label, main: true as const, run: () => host.fix(row) }]),
                ],
                ...(busy ? { busy: true as const } : {}),
                ...said(`failure`, failure),
            };
        }),
        rows.length,
    ),
    path: host.inbox,
});

/** The findings that need the reader, all of them on one card named for the Inbox, which it opens. */
export const OWED = `owed`;
export const owedCard = (rows: readonly InboxRow[], host: FindingsHost, page: CardPage): LiveCard => ({
    ...findingsCard(OWED, rows, host, page),
    mark: mark(`inbox`, `warning`),
    title: t(`inbox.title`),
    loud: `warning`,
});

/** Those that can wait, under it: shut until a press shows them, as the web's panel of them starts folded, and lit by nothing. */
export const CAN_WAIT = `can-wait`;
export const waitCard = (rows: readonly InboxRow[], host: FindingsHost, page: CardPage): LiveCard => ({
    ...findingsCard(CAN_WAIT, rows, host, page),
    mark: mark(`inbox`),
    title: t(`inbox.move.wait`),
    rest: 0,
});

/** Something that waits on a person and is no chat's: read on its own page, where it is answered. */
export const askCard = (
    ask: BoardAsk,
    now: number,
    { path, past, dismiss }: { readonly path: string; readonly past: boolean; readonly dismiss?: (() => void) | undefined },
): LiveCard => ({
    id: `ask:${ask.key}`,
    lane: `attention`,
    at: `under`,
    ...(past ? { pile: `asks` } : {}),
    mark: mark(ask.icon, ask.broken === true ? `danger` : `warning`),
    title: ask.title,
    ...said(`end`, ask.since === undefined ? undefined : formatAge(ask.since, now)),
    ...said(`says`, joined([ask.kind, ask.context])),
    presses: [
        ...(dismiss === undefined ? [] : [{ id: `dismiss`, label: t(`ui.action.dismiss`), run: dismiss }]),
        { id: `review`, label: t(`agents.asks.review`), main: true, opens: true },
    ],
    path,
});
