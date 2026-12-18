import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { leftOpenLine } from "./leftOpenLine";

const item = (id: string, kind?: LeftOpenItem[`kind`]): LeftOpenItem => {
    const made: LeftOpenItem = { id, text: `item ${id}` };
    if (kind !== undefined) {
        made.kind = kind;
    }
    return made;
};
const held = (...items: [LeftOpenItem, ...LeftOpenItem[]]): LeftOpen => ({ at: 1, run: `run-1`, items });

describe(`leftOpenLine`, () => {
    it(`lists nothing when nothing is left open`, () => {
        expect(leftOpenLine(undefined, false)).toEqual({ items: [], rollouts: [], counts: [], calls: false });
    });

    it(`counts by kind, what calls the reader first, and lists rollouts last`, () => {
        const line = leftOpenLine(held(item(`a`, `rollout`), item(`b`, `owner`), item(`c`, `work`), item(`d`, `owner`)), false);
        expect(line.items.map((each) => each.id)).toEqual([`b`, `c`, `d`, `a`]);
        expect(line.counts).toEqual([
            { group: `owner`, count: 2 },
            { group: `work`, count: 1 },
            { group: `rollout`, count: 1 },
        ]);
        expect(line.rollouts).toEqual([]);
        expect(line.calls).toBe(true);
    });

    it(`leaves rollouts to the Landed line while it holds them`, () => {
        const line = leftOpenLine(held(item(`a`, `owner`), item(`b`, `rollout`), item(`c`, `rollout`)), true);
        expect(line.items.map((each) => each.id)).toEqual([`a`]);
        expect(line.rollouts.map((each) => each.id)).toEqual([`b`, `c`]);
        expect(line.counts).toEqual([{ group: `owner`, count: 1 }]);
    });

    it(`draws no line when only rollouts are left and the Landed line says them`, () => {
        const line = leftOpenLine(held(item(`a`, `rollout`)), true);
        expect(line.items).toEqual([]);
        expect(line.rollouts.map((each) => each.id)).toEqual([`a`]);
    });

    it(`does not call the reader for rollouts alone`, () => {
        const line = leftOpenLine(held(item(`a`, `rollout`), item(`b`, `rollout`)), false);
        expect(line.calls).toBe(false);
        expect(line.counts).toEqual([{ group: `rollout`, count: 2 }]);
    });

    it(`counts an unsorted line as work`, () => {
        const line = leftOpenLine(held(item(`a`), item(`b`, `work`)), false);
        expect(line.counts).toEqual([{ group: `work`, count: 2 }]);
        expect(line.calls).toBe(true);
    });
});
