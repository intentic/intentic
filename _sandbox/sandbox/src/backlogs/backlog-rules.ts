import { type Backlog, type BacklogItem, type BacklogItemAdd, type BacklogItemState, type BacklogOrder, type BacklogPace, type BacklogSummary, type BatchSession, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import type { Zone } from "@intentic/sandbox-contract/time/zone";
import { opt, present } from "../opt.js";
import { nextDaily } from "../workload/zone-clock.js";
import type { BacklogLedger } from "./backlogs-store.js";

// What a backlog does next, decided from its ledger and the clock alone.

// Kept going with no end, a list that is caught up gets its new items one or two at a time: they wait up to this long for
// a full batch, since an agent reads the brief and the code again for each one.
const PART_BATCH_MS = 60 * 60_000;
// After a batch that settled nothing, before the one more it gets.
const AFTER_EMPTY_MS = 5 * 60_000;
const EMPTY_LIMIT = 2;
// Batches an item may be in without a word on it, before a person is asked.
const TRIES_LIMIT = 2;
// Settled items kept, the newest: what a source names again is known by them.
const SETTLED_KEPT = 5000;

const utcMonthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);

const BY_ORDER: Record<BacklogOrder, (a: BacklogItem, b: BacklogItem) => number> = {
    oldest: (a, b) => a.at - b.at,
    newest: (a, b) => b.at - a.at,
    // Alike in rank, the older first, so a list where nothing is ranked reads as the default one.
    top: (a, b) => (b.rank ?? 0) - (a.rank ?? 0) || a.at - b.at,
};

const lastMonth = (pace: BacklogPace): string | undefined => (pace.kind === "going" && pace.until?.kind === "month" ? pace.until.month : undefined);

/** The waiting items in the order they are taken, kept to the source and the month the pace names; approved ones whatever it names, first. */
export const inLine = ({ order }: Pick<Backlog, "order">, { items, group, pace }: Pick<BacklogLedger, "items" | "group" | "pace">): BacklogItem[] => {
    const month = lastMonth(pace);
    const reached = (item: BacklogItem): boolean => (group === undefined || item.group === group) && (month === undefined || utcMonthOf(item.at) <= month);
    const waiting = items.filter((item) => item.state === "waiting" && (item.approved === true || reached(item)));
    return waiting.toSorted((a, b) => Number(b.approved === true) - Number(a.approved === true) || BY_ORDER[order](a, b));
};

export type Step =
    // Nothing to wait for: switched off, or caught up until something is added.
    | { readonly kind: "rest" }
    | { readonly kind: "wait"; readonly at: number }
    // `day` is the daily moment this batch answers.
    | { readonly kind: "take"; readonly items: readonly string[]; readonly day?: number }
    // The day came with nothing to take.
    | { readonly kind: "skip"; readonly day: number }
    // What the pace was to run until is reached.
    | { readonly kind: "reached" };

const ids = (items: readonly BacklogItem[]): string[] => items.map(({ id }) => id);

const dailyStep = (at: string, batch: readonly BacklogItem[], ledger: BacklogLedger, now: number, zone: Zone): Step => {
    const day = nextDaily(at, zone, Math.max(ledger.paceAt, ledger.dayAt ?? 0));
    if (day === undefined) {
        return { kind: "rest" };
    }
    if (day > now) {
        return { kind: "wait", at: day };
    }
    // One that came while the computer slept is late, not lost; several missed days are one batch.
    return batch.length === 0 ? { kind: "skip", day: now } : { kind: "take", items: ids(batch), day: now };
};

const goingStep = ({ until }: Extract<BacklogPace, { kind: "going" }>, size: number, batch: readonly BacklogItem[], ledger: BacklogLedger, now: number): Step => {
    if (until?.kind === "time" && now >= until.at) {
        return { kind: "reached" };
    }
    if (batch.length === 0) {
        return until === undefined ? { kind: "rest" } : { kind: "reached" };
    }
    const held = [
        ...(ledger.empty > 0 ? [(ledger.lastAt ?? 0) + AFTER_EMPTY_MS] : []),
        ...(until === undefined && batch.length < size && !batch.some(({ approved }) => approved) ? [(ledger.lastAt ?? 0) + PART_BATCH_MS] : []),
    ];
    const at = Math.max(0, ...held);
    return at > now ? { kind: "wait", at: until?.kind === "time" ? Math.min(at, until.at) : at } : { kind: "take", items: ids(batch) };
};

export const nextStep = (backlog: Pick<Backlog, "order" | "batch">, ledger: BacklogLedger, now: number, zone: Zone): Step => {
    const line = inLine(backlog, ledger);
    const batch = line.slice(0, backlog.batch);
    // A person's yes is not kept waiting for a pace.
    const approved = batch.filter((item) => item.approved === true);
    if (approved.length > 0 && ledger.pace.kind !== "going" && ledger.empty < EMPTY_LIMIT) {
        const again = ledger.empty === 0 ? 0 : (ledger.lastAt ?? 0) + AFTER_EMPTY_MS;
        return again > now ? { kind: "wait", at: again } : { kind: "take", items: ids(approved) };
    }
    switch (ledger.pace.kind) {
        case "off":
            return { kind: "rest" };
        case "daily":
            return dailyStep(ledger.pace.at, batch, ledger, now, zone);
        case "going":
            return goingStep(ledger.pace, backlog.batch, batch, ledger, now);
    }
};

const changed = (ledger: BacklogLedger, wanted: ReadonlySet<string>, change: (item: BacklogItem) => BacklogItem): BacklogLedger => ({
    ...ledger,
    items: ledger.items.map((item) => (wanted.has(item.id) ? change(item) : item)),
});

const without = <K extends keyof BacklogItem>(item: BacklogItem, ...keys: readonly K[]): Omit<BacklogItem, K> => {
    const rest = { ...item };
    for (const key of keys) {
        delete rest[key];
    }
    return rest;
};

/** The ledger with these items taken into a batch, less any somebody settled since; as it was where none is left. */
export const taken = (ledger: BacklogLedger, step: Extract<Step, { kind: "take" }>, conversationId: string, now: number): BacklogLedger => {
    const wanted = new Set(step.items);
    const items = ids(ledger.items.filter((item) => item.state === "waiting" && wanted.has(item.id)));
    if (ledger.batch !== undefined || items.length === 0) {
        return ledger;
    }
    return {
        ...changed(ledger, new Set(items), (item) => ({ ...item, state: "working", conversationId })),
        batch: { conversationId, items, startedAt: now, resumed: 0 },
        chat: { conversationId, batches: ledger.chat?.conversationId === conversationId ? ledger.chat.batches + 1 : 1 },
        ...opt("dayAt", step.day),
    };
};

export type BatchEnd = { readonly kind: "ended" } | { readonly kind: "stopped" } | { readonly kind: "failed"; readonly detail: string };

const NOTHING_SETTLED = "The agent finished without recording what came of any item.";

/** The ledger once its batch is over: what it left unsettled goes back in line, and a pace that ran out or keeps failing goes off. */
export const ended = (ledger: BacklogLedger, end: BatchEnd, now: number): BacklogLedger => {
    const { batch, ...rest } = ledger;
    if (batch === undefined) {
        return ledger;
    }
    const mine = new Set(batch.items);
    const settled = ledger.items.some((item) => mine.has(item.id) && item.state !== "working" && item.state !== "waiting");
    const items = ledger.items.map((item): BacklogItem => {
        if (!mine.has(item.id) || item.state !== "working") {
            return item;
        }
        // A batch that was cut short says nothing about the item.
        const tries = item.tries + (end.kind === "ended" ? 1 : 0);
        return tries < TRIES_LIMIT
            ? { ...item, state: "waiting", tries }
            : { ...without(item, "approved"), state: "ask", tries, settledAt: now, note: `In ${tries} batches, and no word on what came of it.` };
    });
    // What somebody stopped does not start again by itself.
    const empty = settled ? 0 : end.kind === "stopped" ? EMPTY_LIMIT : ledger.empty + 1;
    const trouble = end.kind === "failed" ? end.detail : settled || end.kind === "stopped" ? undefined : NOTHING_SETTLED;
    const { trouble: _before, ...base } = rest;
    return { ...base, items, lastAt: now, empty, ...opt("trouble", trouble), pace: paceAfter(ledger.pace, end, empty) };
};

const OFF: BacklogPace = { kind: "off" };

const paceAfter = (pace: BacklogPace, end: BatchEnd, empty: number): BacklogPace => {
    if (pace.kind !== "going") {
        // A day that went wrong, or that somebody stopped, is one day.
        return pace;
    }
    if (end.kind === "stopped" || empty >= EMPTY_LIMIT) {
        return OFF;
    }
    if (pace.until?.kind !== "batches" || end.kind !== "ended") {
        return pace;
    }
    return pace.until.left <= 1 ? OFF : { kind: "going", until: { kind: "batches", left: pace.until.left - 1 } };
};

/** Whether another batch follows the one running as soon as it ends, so its chat reads as going on in between. */
export const goesOn = (backlog: Pick<Backlog, "order" | "batch">, ledger: BacklogLedger, now: number): boolean =>
    ledger.pace.kind === "going" &&
    ledger.empty === 0 &&
    paceAfter(ledger.pace, { kind: "ended" }, 0).kind === "going" &&
    !(ledger.pace.until?.kind === "time" && now >= ledger.pace.until.at) &&
    inLine(backlog, ledger).length >= (ledger.pace.until === undefined ? backlog.batch : 1);

export const paced = (ledger: BacklogLedger, pace: BacklogPace, group: string | null | undefined, now: number): BacklogLedger => {
    const { trouble: _trouble, dayAt: _dayAt, group: before, ...rest } = ledger;
    return { ...rest, pace, paceAt: now, empty: 0, ...opt("group", group === undefined ? before : (group ?? undefined)) };
};

/** The ledger with the items it did not hold; `added` is how many those were. */
export const withItems = (ledger: BacklogLedger, items: readonly BacklogItemAdd[], now: number): { readonly ledger: BacklogLedger; readonly added: number } => {
    const known = new Set(ledger.items.map(({ id }) => id));
    const fresh: BacklogItem[] = [];
    for (const { state = "waiting", at = now, ...item } of items) {
        if (!known.has(item.id)) {
            known.add(item.id);
            fresh.push({ ...item, at, state, tries: 0, ...opt("settledAt", state === "waiting" ? undefined : now) });
        }
    }
    if (fresh.length === 0) {
        return { ledger, added: 0 };
    }
    const all = [...ledger.items, ...fresh];
    const settled = all.filter(isSettled).toSorted((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
    const dropped = new Set(settled.slice(SETTLED_KEPT).map(({ id }) => id));
    return { ledger: { ...ledger, items: all.filter(({ id }) => !dropped.has(id)) }, added: fresh.length };
};

export interface Settling {
    readonly items: readonly string[];
    readonly state: Exclude<BacklogItemState, "working">;
    readonly note?: string | undefined;
    readonly conversationId?: string | undefined;
}

export const settledItems = (ledger: BacklogLedger, { items, state, note, conversationId }: Settling, now: number): BacklogLedger =>
    changed(ledger, new Set(items), (item) => ({
        ...without(item, "note", "settledAt", "approved"),
        state,
        ...opt("note", note),
        ...opt("conversationId", conversationId ?? item.conversationId),
        ...opt("settledAt", state === "waiting" ? undefined : now),
        tries: 0,
    }));

/** A person's answer to what an agent asked: yes puts it back in line with its note, which the next batch reads. */
export const answered = (ledger: BacklogLedger, items: readonly string[], go: boolean, now: number): BacklogLedger => {
    const asked = new Set(ledger.items.flatMap((item) => (item.state === "ask" && items.includes(item.id) ? [item.id] : [])));
    return {
        ...changed(ledger, asked, (item) => (go ? { ...without(item, "settledAt"), state: "waiting", tries: 0, approved: true } : { ...item, state: "nothing", settledAt: now })),
        empty: go ? 0 : ledger.empty,
    };
};

export const isSettled = ({ state }: Pick<BacklogItem, "state">): boolean => state === "done" || state === "nothing";

const NONE: Record<BacklogItemState, number> = { waiting: 0, working: 0, done: 0, nothing: 0, ask: 0 };

export const summaryOf = ({ brief: _brief, ...backlog }: Backlog, ledger: BacklogLedger, now: number, zone: Zone, session?: BatchSession): BacklogSummary => {
    const mine = ledger.items.filter((item) => ledger.group === undefined || item.group === ledger.group);
    const counts = { ...NONE };
    const months = new Map<string, { waiting: number; settled: number }>();
    for (const item of mine) {
        counts[item.state] += 1;
        const month = months.get(utcMonthOf(item.at)) ?? { waiting: 0, settled: 0 };
        month[isSettled(item) || item.state === "ask" ? "settled" : "waiting"] += 1;
        months.set(utcMonthOf(item.at), month);
    }
    const groups = new Map<string, number>();
    for (const { group, state } of ledger.items) {
        if (group !== undefined) {
            groups.set(group, (groups.get(group) ?? 0) + (state === "waiting" || state === "working" ? 1 : 0));
        }
    }
    const step = ledger.batch === undefined ? nextStep(backlog, ledger, now, zone) : undefined;
    const byId = new Map(ledger.items.map((item) => [item.id, item]));
    const batchNow = (ledger.batch?.items ?? []).flatMap((id) => {
        const item = byId.get(id);
        return item === undefined ? [] : [{ id, title: item.title, state: item.state, ...opt("url", item.url) }];
    });
    const fields = { pace: ledger.pace, batchNow, counts, ...present({ nextAt: step?.kind === "wait" ? step.at : step?.kind === "take" ? now : undefined }) };
    return {
        ...backlog,
        ...fields,
        groups: [...groups].map(([name, waiting]) => ({ name, waiting })).toSorted((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name)),
        months: [...months].map(([month, count]) => ({ month, ...count })).toSorted((a, b) => a.month.localeCompare(b.month)),
        // One answer for every surface: a turn held after a wall (a spent allowance's re-run, an outage) is held, not running,
        // though its items stay on the open batch's ledger until the turn runs again.
        standing: deriveStanding(fields, now, ledger.batch === undefined ? undefined : (session ?? { live: true })),
        ...present({
            group: ledger.group,
            conversationId: ledger.chat?.conversationId,
            lastAt: ledger.lastAt,
            trouble: ledger.trouble,
        }),
    };
};
