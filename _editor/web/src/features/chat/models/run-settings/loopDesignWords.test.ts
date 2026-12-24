import { type LoopDesign, loopDesignLine } from "@intentic/sandbox-contract/schemas/loops";
import { loopDesignWords } from "./loopDesignWords";

const design = (over: Partial<LoopDesign>): LoopDesign => ({
    id: `polish`,
    name: `Polish`,
    context: `fresh`,
    output: { kind: `claim` },
    checks: [],
    maxIterations: 5,
    stallLimit: 2,
    ...over,
});

// One design per way the line can end, and both ceilings.
const designs: readonly LoopDesign[] = [
    design({ checks: [{ kind: `command`, command: `pnpm test` }], maxSpendUsd: 3 }),
    design({ checks: [{ kind: `judge`, rubric: `Is it done?` }], maxIterations: 1 }),
    design({ output: { kind: `none` } }),
    design({}),
];

test(`in English it reads exactly as the contract's line`, () => {
    expect(designs.map(loopDesignWords)).toEqual(designs.map(loopDesignLine));
});
