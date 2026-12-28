import type { MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import { useFreeMemory } from "./freeMemory";

const GB = 1024 ** 3;

it(`runs one press at a time, keeps it when asked to clear, then holds what came of it until cleared`, async () => {
    const answer = Promise.withResolvers<MemoryReclaimResult>();
    const reclaim = jest.fn(() => answer.promise);
    const pressed = jest.fn();
    const { state, press, clear } = useFreeMemory(pressed, reclaim);
    const first = press();
    await press();
    clear();
    expect([reclaim.mock.calls.length, state.value]).toEqual([1, { kind: `running` }]);
    expect(pressed).not.toHaveBeenCalled();
    answer.resolve({ outcome: `reclaimed`, givenBytes: 1.5 * GB, host: { name: `rog`, beforeBytes: 4 * GB, afterBytes: 5 * GB } });
    await first;
    expect(state.value).toEqual({ kind: `done`, text: `Windows gained 1.0 GB · 5.0 GB free`, again: true });
    // The strip's own figures are read again, rather than standing until their next poll.
    expect(pressed).toHaveBeenCalledTimes(1);
    clear();
    expect(state.value).toEqual({ kind: `idle` });
});

// 2026-12-28: the button was there, and the press answered "Not now · this sandbox is short itself".
it.each<[string, MemoryReclaimResult, string]>([
    [`a daemon that refused it`, { outcome: `refused`, why: `stalling` }, `Nothing to free in this sandbox`],
    [`one Windows felt none of`, { outcome: `reclaimed`, givenBytes: GB, host: { name: `rog`, beforeBytes: 4 * GB, afterBytes: 4 * GB } }, `Nothing gained · WSL kept 1.0 GB`],
])(`offers no other press after %s`, async (_name, result, text) => {
    const { state, press } = useFreeMemory(() => undefined, () => Promise.resolve(result));
    await press();
    expect(state.value).toEqual({ kind: `done`, text, again: false });
});

it(`says why a press failed`, async () => {
    const { state, press } = useFreeMemory(() => undefined, () => Promise.reject(new Error(`the link dropped`)));
    await press();
    expect(state.value).toEqual({ kind: `failed`, text: `Couldn't free memory: the link dropped` });
});
