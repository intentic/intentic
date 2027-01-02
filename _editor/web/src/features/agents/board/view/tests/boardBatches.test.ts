import { type BacklogSummary, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import { effectScope, ref, shallowRef } from "vue";
import type { ScheduledRun } from "../../../../../models/fleet/batches/upcoming";
import type { BoardAsk } from "../../../../asks/boardAsks";
import type { InboxRow } from "../../../../inbox/inboxSources";

// What the lanes hold beside the agents' own cards, counted: a phone draws a lane by it, and Up next says when its first goes.

const HOUR = 3_600_000;
const now = Date.now();
const backlogs = shallowRef<readonly BacklogSummary[]>([]);
const findings = shallowRef<{ readonly nextAt?: number; readonly waiting: readonly unknown[] } | undefined>(undefined);
const scheduled = shallowRef<readonly ScheduledRun[]>([]);
jest.doMock(`../../../../../models/fleet/batches/useBacklogs`, () => ({ useBacklogs: () => ({ backlogs }) }));
jest.doMock(`../../../../../models/fleet/batches/useFindings`, () => ({ useFindings: () => ({ findings }) }));
jest.doMock(`../../../../../models/fleet/batches/useScheduledRuns`, () => ({ useScheduledRuns: () => ({ scheduled }) }));
const { useBoardBatches } = await import("../boardBatches");
const { registerAskSource } = await import("../../../../asks/askSources");

const list = (id: string, over: Partial<BacklogSummary> = {}): BacklogSummary => {
    const base: Omit<BacklogSummary, `standing`> = {
    id,
    title: id,
    batch: 5,
    order: `oldest`,
    pace: { kind: `off` },
    counts: { waiting: 3, working: 0, done: 0, nothing: 0, ask: 0 },
    groups: [],
    months: [],
    batchNow: [],
    ...over,
};
    return { ...base, standing: over.standing ?? deriveStanding(base, now) };
};
const run = (id: string, at: number): ScheduledRun => ({ id, title: id, at, checks: false });
// SAFETY: the board counts the asks and hands them on; it reads nothing of one.
const ask = { key: `access:ann@example.com` } as BoardAsk;
// SAFETY: as the asks, handed on; of a finding only whose move it is and how bad are read.
const row = (key: string, severity: string) => ({ key, finding: { id: key, move: `you`, severity } }) as unknown as InboxRow;
const found: readonly InboxRow[] = [row(`one`, `danger`), row(`two`, `warning`), row(`bump`, `info`)];

it(`holds what came of a yes: what is still to happen as one row of Up next, soonest first, and what was done as one panel of Finished, newest first`, () => {
    backlogs.value = [];
    findings.value = undefined;
    scheduled.value = [];
    const rows = (...ats: readonly (number | undefined)[]) => ats.map((at, index) => ({ id: `${index}`, title: `Post ${index}`, at }));
    const source = registerAskSource(`posts`, { asks: () => [], ahead: () => rows(now + 9 * HOUR, now + HOUR, undefined), settled: () => rows(undefined, now - HOUR, now - 9 * HOUR) });
    const quiet = ref(false);
    const effects = effectScope();
    const batches = effects.run(() => useBoardBatches(quiet, ref([]), ref([])))!;
    const keys = (read: typeof batches.ahead): readonly string[] => read.value.map(({ key }) => key);
    try {
        expect([keys(batches.ahead), keys(batches.settled)]).toEqual([[`posts:2`, `posts:1`, `posts:0`], [`posts:1`, `posts:2`, `posts:0`]]);
        expect(batches.next.value).toEqual({ count: 1, goesAt: now + HOUR });
        expect([batches.rowsIn(`attention`), batches.rowsIn(`active`), batches.rowsIn(`finished`), batches.asked.value]).toEqual([0, 1, 1, 0]);
        // Neither is a match of a search.
        quiet.value = true;
        expect([batches.rowsIn(`active`), batches.rowsIn(`finished`)]).toEqual([0, 0]);
    } finally {
        effects.stop();
        source.dispose();
    }
});

it(`draws a batch running in Active and one held for its session's limit in Up next, off the same summary's standing`, () => {
    const items = [{ id: `a`, title: `A`, state: `working` as const }];
    const at = now + 2 * HOUR;
    backlogs.value = [
        list(`running-one`, { batchNow: items, standing: { kind: `running`, settled: 0, of: 1, last: false } }),
        list(`held-one`, { batchNow: items, standing: { kind: `held`, settled: 0, of: 1, next: { kind: `rerun`, at } } }),
    ];
    const quiet = ref(false);
    const effects = effectScope();
    const batches = effects.run(() => useBoardBatches(quiet, ref([]), shallowRef([])))!;
    try {
        expect(batches.running.value.map(({ id }) => id)).toEqual([`running-one`]);
        expect(batches.waiting.value.map(({ id }) => id)).toEqual([`held-one`]);
        // Held still joins Up next's count and its soonest instant.
        expect(batches.next.value.count).toBe(1);
        expect(batches.rowsIn(`active`)).toBe(2);
    } finally {
        effects.stop();
    }
});

it(`counts the asks, a list's questions and the findings' one card in Attention, and what comes next in Active, quiet or not`, () => {
    backlogs.value = [list(`videos`, { nextAt: now + 3 * HOUR, counts: { waiting: 3, working: 0, done: 0, nothing: 0, ask: 2 } })];
    findings.value = { nextAt: now + 2 * HOUR, waiting: [{}] };
    scheduled.value = [run(`nightly`, now + HOUR), run(`weekly`, now + 9 * HOUR)];
    const quiet = ref(false);
    const owed = shallowRef(found);
    const effects = effectScope();
    const batches = effects.run(() => useBoardBatches(quiet, ref([ask]), owed))!;
    try {
        expect(batches.next.value).toEqual({ count: 3, goesAt: now + HOUR });
        // What can wait takes a row of its own, and asks nothing.
        expect([batches.owed.value.map(({ key }) => key), batches.wait.value.map(({ key }) => key)]).toEqual([[`one`, `two`], [`bump`]]);
        expect([batches.asked.value, batches.rowsIn(`attention`), batches.rowsIn(`active`), batches.rowsIn(`finished`)]).toEqual([3, 4, 3, 0]);
        owed.value = [row(`bump`, `info`)];
        expect([batches.asked.value, batches.rowsIn(`attention`)]).toEqual([2, 3]);
        // Under a search only what matches it is left, which comes already narrowed, and all of it on the one card.
        quiet.value = true;
        expect([batches.owed.value.length, batches.wait.value.length]).toEqual([1, 0]);
        owed.value = [];
        expect([batches.rowsIn(`attention`), batches.rowsIn(`active`), batches.asked.value]).toEqual([1, 0, 1]);
    } finally {
        effects.stop();
    }
});
