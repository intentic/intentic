import { type Backlog, type BacklogItem, type BacklogItemState, type BacklogPace, type BacklogSummary, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import { refuse } from "@intentic/contract-serve";
import { type DemoBacklog, demoBacklogs } from "../../fixture/backlogs";
import { pushRuntime } from "../runtimePush";
import { broadcastRoster, roster } from "./roster";
import { finishCard, putCard, workCard } from "./workCards";

// The lists worked through in batches, as a store: a pace set here starts batches that settle an item every few seconds on
// the batches' chat, until the list, its number, its time or its month runs out, as the daemon's own do
// (_sandbox/sandbox/src/backlogs/backlog-rules.ts).

const ITEM_MS = 2_500;
const BETWEEN_MS = 1_500;

let lists: DemoBacklog[] | undefined;
const store = (): DemoBacklog[] => (lists ??= demoBacklogs(Date.now()));
const listOf = (id: string): DemoBacklog => store().find((list) => list.id === id) ?? refuse(`No backlog ${id}.`, 404);

const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
const lastMonth = (pace: BacklogPace): string | undefined => (pace.kind === `going` && pace.until?.kind === `month` ? pace.until.month : undefined);

const inLine = ({ items, group, pace }: DemoBacklog): BacklogItem[] => {
    const last = lastMonth(pace);
    const reached = (item: BacklogItem): boolean => (group === undefined || item.group === group) && (last === undefined || monthOf(item.at) <= last);
    return items
        .filter((item) => item.state === `waiting` && (item.approved === true || reached(item)))
        .toSorted((a, b) => Number(b.approved === true) - Number(a.approved === true) || a.at - b.at);
};

const nextDaily = (at: string, now: number): number => {
    const [hours = 0, minutes = 0] = at.split(`:`).map(Number);
    const today = new Date(now).setHours(hours, minutes, 0, 0);
    return today > now ? today : today + 86_400_000;
};
const nextAt = (list: DemoBacklog, now: number): number | undefined => {
    const line = inLine(list);
    if (list.batch !== undefined || (line.length === 0 && list.pace.kind !== `daily`)) {
        return undefined;
    }
    if (list.pace.kind === `daily`) {
        return nextDaily(list.pace.at, now);
    }
    return list.pace.kind === `going` || line[0]?.approved === true ? now : undefined;
};

const summaryOf = (list: DemoBacklog): BacklogSummary => {
    const { id, title, size, order, pace, group, items, batch = [], conversationId, trouble, lastAt } = list;
    const mine = items.filter((item) => group === undefined || item.group === group);
    const counts: Record<BacklogItemState, number> = { waiting: 0, working: 0, done: 0, nothing: 0, ask: 0 };
    const groups = new Map<string, number>();
    const months = new Map<string, { waiting: number; settled: number }>();
    for (const item of mine) {
        counts[item.state] += 1;
        const month = months.get(monthOf(item.at)) ?? { waiting: 0, settled: 0 };
        months.set(monthOf(item.at), month);
        month[item.state === `waiting` || item.state === `working` ? `waiting` : `settled`] += 1;
    }
    for (const item of items) {
        groups.set(item.group ?? ``, (groups.get(item.group ?? ``) ?? 0) + (item.state === `waiting` ? 1 : 0));
    }
    const now = Date.now();
    const at = nextAt(list, now);
    const batchNow = items.filter((item) => batch.includes(item.id)).map(({ id: item, title: name, url, state }) => ({ id: item, title: name, state, ...(url === undefined ? {} : { url }) }));
    const fields = { pace, batchNow, counts, ...(at === undefined ? {} : { nextAt: at }) };
    return {
        id,
        title,
        batch: size,
        order,
        ...fields,
        ...(group === undefined ? {} : { group }),
        groups: [...groups].filter(([name]) => name !== ``).map(([name, waiting]) => ({ name, waiting })).toSorted((a, b) => b.waiting - a.waiting),
        months: [...months].map(([month, sums]) => ({ month, ...sums })).toSorted((a, b) => a.month.localeCompare(b.month)),
        standing: deriveStanding(fields, now),
        ...(conversationId === undefined ? {} : { conversationId }),
        ...(at === undefined ? {} : { nextAt: at }),
        ...(lastAt === undefined ? {} : { lastAt }),
        ...(trouble === undefined ? {} : { trouble }),
    };
};

export const backlogsList = (): BacklogSummary[] => store().map(summaryOf);

export const backlogOf = (id: string): Backlog => {
    const { title, brief, size, order } = listOf(id);
    return { id, title, brief, batch: size, order };
};

export const backlogItems = (id: string, state: BacklogItemState | undefined, group: string | undefined, limit: number): { items: BacklogItem[]; total: number } => {
    const items = listOf(id)
        .items.filter((item) => (state === undefined || item.state === state) && (group === undefined || item.group === group))
        .toSorted((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0) || a.at - b.at);
    return { items: items.slice(0, limit), total: items.length };
};

const settleOne = (list: DemoBacklog, id: string, state: BacklogItemState, note?: string): void => {
    list.items = list.items.map((item) => {
        if (item.id !== id) {
            return item;
        }
        const { approved: _approved, note: _note, ...rest } = item;
        return { ...rest, state, settledAt: Date.now(), ...(note === undefined ? {} : { note }) };
    });
};

const chatOf = (list: DemoBacklog): string => (list.conversationId ??= `backlog-${list.id}`);

// Most of what is read is nothing to do; now and then one is worth it.
const WHAT_CAME: readonly BacklogItemState[] = [`nothing`, `done`, `nothing`, `nothing`, `done`];

const endBatch = (list: DemoBacklog): void => {
    const now = Date.now();
    delete list.batch;
    list.lastAt = now;
    finishCard(chatOf(list), now, 0.42);
    const { pace } = list;
    if (pace.kind === `going`) {
        const { until } = pace;
        const over = until !== undefined && (inLine(list).length === 0 || (until.kind === `batches` && until.left <= 1) || (until.kind === `time` && until.at <= now));
        list.pace = over ? { kind: `off` } : until?.kind === `batches` ? { kind: `going`, until: { kind: `batches`, left: until.left - 1 } } : pace;
    }
    pushRuntime(`backlogs`);
    setTimeout(() => go(list), BETWEEN_MS);
};

const work = (list: DemoBacklog, at: number): void => {
    setTimeout(() => {
        const id = list.batch?.[at];
        if (id === undefined) {
            endBatch(list);
            return;
        }
        settleOne(list, id, WHAT_CAME[at % WHAT_CAME.length] ?? `nothing`);
        pushRuntime(`backlogs`);
        work(list, at + 1);
    }, ITEM_MS);
};

// Starts the list's next batch, where its pace or a yes has one due.
const go = (list: DemoBacklog): void => {
    const line = inLine(list);
    const due = list.pace.kind === `going` ? line : line.filter((item) => item.approved === true);
    const batch = due.slice(0, list.size).map(({ id }) => id);
    if (list.batch !== undefined || batch.length === 0) {
        return;
    }
    list.batch = batch;
    delete list.trouble;
    list.items = list.items.map((item) => (batch.includes(item.id) ? { ...item, state: `working` } : item));
    putCard(workCard({ id: chatOf(list), title: list.title, now: Date.now() }));
    broadcastRoster();
    pushRuntime(`backlogs`);
    work(list, 0);
};

export const paceBacklog = (id: string, pace: BacklogPace, group: string | null | undefined): BacklogSummary => {
    const list = listOf(id);
    list.pace = pace;
    if (group === null) {
        delete list.group;
    } else if (group !== undefined) {
        list.group = group;
    }
    delete list.trouble;
    setTimeout(() => go(list), BETWEEN_MS);
    pushRuntime(`backlogs`);
    return summaryOf(list);
};

const named = (list: DemoBacklog, ids: readonly string[]) => {
    const known = new Set(list.items.map((item) => item.id));
    return { settled: ids.filter((id) => known.has(id)), unknown: ids.filter((id) => !known.has(id)) };
};

export const settleBacklog = (id: string, items: readonly string[], state: BacklogItemState, note: string | undefined) => {
    const list = listOf(id);
    for (const item of items) {
        settleOne(list, item, state, note);
    }
    pushRuntime(`backlogs`);
    return named(list, items);
};

export const answerBacklog = (id: string, items: readonly string[], yes: boolean) => {
    const list = listOf(id);
    if (yes) {
        list.items = list.items.map((item) => (items.includes(item.id) && item.state === `ask` ? { ...item, state: `waiting`, approved: true } : item));
        setTimeout(() => go(list), BETWEEN_MS);
    } else {
        for (const item of items) {
            settleOne(list, item, `nothing`);
        }
    }
    pushRuntime(`backlogs`);
    return named(list, items);
};

export const saveBacklog = ({ id, title, brief, batch, order }: Backlog): BacklogSummary => {
    const held = store().find((list) => list.id === id);
    const list: DemoBacklog = { pace: { kind: `off` }, items: [], ...held, id, title, brief, size: batch, order };
    lists = held === undefined ? [...store(), list] : store().map((each) => (each.id === id ? list : each));
    pushRuntime(`backlogs`);
    return summaryOf(list);
};

export const addToBacklog = (id: string, items: readonly BacklogItem[]) => {
    const list = listOf(id);
    const known = new Set(list.items.map((item) => item.id));
    const added = items.filter((item) => !known.has(item.id));
    list.items = [...list.items, ...added];
    setTimeout(() => go(list), BETWEEN_MS);
    pushRuntime(`backlogs`);
    return { added: added.length, known: items.length - added.length };
};

export const removeBacklog = (id: string): void => {
    listOf(id);
    lists = store().filter((list) => list.id !== id);
    pushRuntime(`backlogs`);
};

// A page opened on a batch under way finds it going, on the chat it runs in.
for (const list of store()) {
    if (list.batch !== undefined && !roster.agents.some(({ id }) => id === chatOf(list))) {
        roster.agents = [workCard({ id: chatOf(list), title: list.title, now: Date.now() - 6 * 60_000 }), ...roster.agents];
        work(list, list.batch.findIndex((id) => list.items.some((item) => item.id === id && item.state === `working`)));
    }
}
