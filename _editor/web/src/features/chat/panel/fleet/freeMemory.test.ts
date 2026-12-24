import type { MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import { useFreeMemory } from "./freeMemory";

it(`runs one press at a time, keeps it when asked to clear, then holds what came of it until cleared`, async () => {
    const answer = Promise.withResolvers<MemoryReclaimResult>();
    const reclaim = jest.fn(() => answer.promise);
    const { state, press, clear } = useFreeMemory(reclaim);
    const first = press();
    await press();
    clear();
    expect([reclaim.mock.calls.length, state.value]).toEqual([1, { kind: `running` }]);
    answer.resolve({ outcome: `refused`, why: `small` });
    await first;
    expect(state.value).toEqual({ kind: `done`, text: `This sandbox holds too little memory to give any back.` });
    clear();
    expect(state.value).toEqual({ kind: `idle` });
});

it(`says why a press failed`, async () => {
    const { state, press } = useFreeMemory(() => Promise.reject(new Error(`the link dropped`)));
    await press();
    expect(state.value).toEqual({ kind: `failed`, text: `Couldn't free memory: the link dropped` });
});
