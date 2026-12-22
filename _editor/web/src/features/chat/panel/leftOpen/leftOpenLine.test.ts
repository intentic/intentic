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
        expect(leftOpenLine(undefined)).toEqual({ items: [], counts: [] });
    });

    it(`counts by kind, what calls the reader first, an unsorted line as work`, () => {
        const line = leftOpenLine(held(item(`a`), item(`b`, `owner`), item(`c`, `work`), item(`d`, `owner`)));
        expect(line.items.map((each) => each.id)).toEqual([`a`, `b`, `c`, `d`]);
        expect(line.counts).toEqual([
            { group: `owner`, count: 2 },
            { group: `work`, count: 2 },
        ]);
    });

    it(`leaves out the rollouts an older sandbox sends, and draws no line for them alone`, () => {
        expect(leftOpenLine(held(item(`a`, `rollout`), item(`b`, `work`))).items.map((each) => each.id)).toEqual([`b`]);
        expect(leftOpenLine(held(item(`a`, `rollout`)))).toEqual({ items: [], counts: [] });
    });
});
