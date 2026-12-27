import type { CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { currentJob, itemPercent, jobPercent, jobView, lastEnded } from "./copyJob";

const item = (label: string, phase: CopyJobItem[`phase`], more: Partial<CopyJobItem> = {}): CopyJobItem => ({
    id: `app:${label}`,
    kind: `app`,
    label,
    phase,
    undoable: false,
    ...more,
});
const job = (items: CopyJobItem[], more: Partial<CopyJob> = {}): CopyJob => ({
    id: `copy`,
    from: { name: `home` },
    phase: `running`,
    items,
    progress: { done: 25, total: 100 },
    startedAt: 1,
    updatedAt: 1,
    ...more,
});

describe(`where a copy stands`, () => {
    it(`tells what moves, what waits on the person and what is over apart`, () => {
        const view = jobView(
            job([
                item(`a`, `copying`),
                item(`b`, `setting-up`),
                item(`c`, `waiting`),
                item(`d`, `done`),
                item(`e`, `done`, { next: { kind: `sign-in` } }),
                item(`f`, `failed`),
                item(`g`, `undone`),
            ]),
        );
        expect(view.active.map((each) => each.label)).toEqual([`a`, `b`]);
        expect(view.left.map((each) => each.label)).toEqual([`e`]);
        expect(view.done.map((each) => each.label)).toEqual([`d`]);
        expect(view.out.map((each) => each.label)).toEqual([`g`]);
        expect([view.settled, view.total]).toEqual([4, 7]);
    });

    it(`measures by bytes, or by how many are over while no total is known`, () => {
        expect(jobPercent(job([]))).toBe(25);
        expect(jobPercent(job([item(`a`, `done`), item(`b`, `waiting`)], { progress: { done: 9 } }))).toBe(50);
        expect(itemPercent(item(`a`, `copying`, { progress: { done: 1, total: 4 } }))).toBe(25);
        expect(itemPercent(item(`a`, `copying`, { progress: { done: 1 } }))).toBeUndefined();
    });

    it(`shows the copy that goes on ahead of a newer one that ended`, () => {
        const ended = job([], { id: `ended`, phase: `done`, endedAt: 9 });
        const paused = job([], { id: `paused`, phase: `paused` });
        expect(currentJob([ended, paused])?.id).toBe(`paused`);
        expect(currentJob([ended])?.id).toBe(`ended`);
        expect(currentJob([])).toBeUndefined();
        expect(lastEnded([ended, paused])).toBe(9);
    });
});
