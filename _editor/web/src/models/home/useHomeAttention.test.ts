import { waitFor } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { queryClient } from "../../lib/queryPersistence";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { attentionKey } from "./useAttentionMine";
import { inSetup } from "../../testing/inSetup";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { type AttentionSource, useHomeAttention } from "./useHomeAttention";

const box = (id: string) => sandboxSummary({ id, lastSeenAt: new Date(0).toISOString(), daemonUrl: `https://${id}.test` });
// The active sandbox and whether its live connection is up: only the active one is ever proven reachable.
const sourceOf = () => {
    const activeSandboxId = ref<string | undefined>(`a`);
    const reachable = ref(false);
    return {
        sandboxes: ref([box(`a`), box(`b`)]),
        activeSandboxId,
        reachable,
        live: (id: string) => reachable.value && activeSandboxId.value === id,
        onScreen: ref(true),
        read: jest.fn<AttentionSource[`read`]>().mockRejectedValue(new Error(`asleep`)),
    };
};
const seam = (source: ReturnType<typeof sourceOf>): AttentionSource => ({ ...source, reachable: source.live });

let stop = (): void => undefined;
afterEach(() => {
    stop();
    queryClient.clear();
});

it(`lights the reconnected sandbox immediately and refreshes its attention without waiting for the poll`, async () => {
    const source = sourceOf();
    const mounted = inSetup(() => useHomeAttention({ everyMs: 60_000 }, seam(source)));
    stop = mounted.stop;
    const readings = mounted.result;
    await waitFor(() => expect(readings.value.get(`a`)).toEqual({ needsYou: undefined, unreachable: true }));

    const refreshed = Promise.withResolvers<{ needsYou: number }>();
    source.read.mockReturnValue(refreshed.promise);
    source.reachable.value = true;
    await nextTick();

    expect(readings.value.get(`a`)).toEqual({ needsYou: undefined, unreachable: false });
    expect(readings.value.get(`b`)).toEqual({ needsYou: undefined, unreachable: true });
    // The polls may answer from what another reader cached; the reconnection asks again.
    expect(source.read.mock.calls).toEqual([[`a`, false], [`b`, false], [`a`, true]]);
    refreshed.resolve({ needsYou: 3 });
    await waitFor(() => expect(readings.value.get(`a`)).toEqual({ needsYou: 3, unreachable: false }));
});

it(`keeps a live sandbox lit when a request from before its wake fails late`, async () => {
    const source = sourceOf();
    const stale = Promise.withResolvers<{ needsYou: number }>();
    source.read.mockReturnValue(stale.promise);
    const mounted = inSetup(() => useHomeAttention({ everyMs: 60_000 }, seam(source)));
    stop = mounted.stop;

    source.reachable.value = true;
    await nextTick();
    stale.reject(new Error(`old connection closed`));
    await waitFor(() => expect(mounted.result.value.get(`b`)).toEqual({ needsYou: undefined, unreachable: true }));
    expect(mounted.result.value.get(`a`)).toEqual({ needsYou: undefined, unreachable: false });
    expect(source.read.mock.calls).toEqual([[`a`, false], [`b`, false]]);

    source.activeSandboxId.value = `b`;
    await nextTick();
    expect(mounted.result.value.get(`a`)).toEqual({ needsYou: undefined, unreachable: true });
    expect(mounted.result.value.get(`b`)).toEqual({ needsYou: undefined, unreachable: false });
});

it(`preserves the last attention count when its refresh fails on a live connection`, async () => {
    const source = sourceOf();
    source.read.mockResolvedValue({ needsYou: 4 });
    const mounted = inSetup(() => useHomeAttention({ everyMs: 60_000 }, seam(source)));
    stop = mounted.stop;
    await waitFor(() => expect(mounted.result.value.get(`a`)).toEqual({ needsYou: 4, unreachable: false }));

    source.read.mockRejectedValue(new Error(`attention unavailable`));
    source.reachable.value = true;
    await waitFor(() => expect(source.read).toHaveBeenCalledTimes(3));
    expect(mounted.result.value.get(`a`)).toEqual({ needsYou: 4, unreachable: false });
});

it(`runs no clock while the window is out of sight, and asks every box once it is back`, async () => {
    jest.useFakeTimers();
    try {
        const source = sourceOf();
        source.read.mockResolvedValue({ needsYou: 0 });
        source.onScreen.value = false;
        const mounted = inSetup(() => useHomeAttention({ everyMs: 1_000 }, seam(source)));
        stop = mounted.stop;

        jest.advanceTimersByTime(5_000);
        expect(source.read).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);

        source.onScreen.value = true;
        await nextTick();
        expect(source.read.mock.calls).toEqual([[`a`, false], [`b`, false]]);
    } finally {
        jest.useRealTimers();
    }
});

// The desktop app draws This computer in this page's place, out of what this page reads (onScreen.ts `mirrored`).
it(`goes on reading out of sight for a reader that is drawn somewhere else`, async () => {
    const source = sourceOf();
    source.read.mockResolvedValue({ needsYou: 0 });
    source.onScreen.value = false;
    const shown = ref(true);
    const mounted = inSetup(() => useHomeAttention({ everyMs: 1_000, shown }, seam(source)));
    stop = mounted.stop;

    await nextTick();
    expect(source.read.mock.calls).toEqual([[`a`, false], [`b`, false]]);
});

// A sandbox that fell asleep under a rail left on screen is asleep, not broken, and only the list can say so.
it(`asks for the list again when a box goes quiet that the list calls awake, and not for one it says sleeps`, async () => {
    const relist = jest.fn();
    const asleep = { ...sourceOf(), sandboxes: ref([{ ...box(`b`), sleep: { heardAt: `2026-12-21T09:00:00Z`, wakeable: true } }]) };
    const quiet = inSetup(() => useHomeAttention({ everyMs: 60_000 }, { ...seam(asleep), relist }));
    stop = quiet.stop;
    await waitFor(() => expect(quiet.result.value.get(`b`)?.unreachable).toBe(true));
    expect(relist).not.toHaveBeenCalled();
    stop();
    queryClient.clear();

    const source = sourceOf();
    source.read.mockResolvedValue({ needsYou: 0 });
    source.sandboxes.value = [box(`a`)];
    const mounted = inSetup(() => useHomeAttention({ everyMs: 60_000 }, { ...seam(source), relist }));
    stop = mounted.stop;
    await waitFor(() => expect(mounted.result.value.get(`a`)?.unreachable).toBe(false));
    expect(relist).not.toHaveBeenCalled();

    source.read.mockRejectedValue(new Error(`asleep`));
    await queryClient.invalidateQueries({ queryKey: attentionKey(sandboxScopeOf(`a`)) });
    window.dispatchEvent(new Event(`focus`));
    await waitFor(() => expect(mounted.result.value.get(`a`)?.unreachable).toBe(true));
    expect(relist).toHaveBeenCalledTimes(1);
});

it(`runs no clock while there is no other box to ask`, async () => {
    jest.useFakeTimers();
    try {
        const source = sourceOf();
        source.read.mockResolvedValue({ needsYou: 0 });
        source.sandboxes.value = [box(`a`)];
        const mounted = inSetup(() => useHomeAttention({ everyMs: 1_000, skip: () => `a` }, seam(source)));
        stop = mounted.stop;

        jest.advanceTimersByTime(5_000);
        expect(source.read).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);

        source.sandboxes.value = [box(`a`), box(`b`)];
        await nextTick();
        expect(source.read.mock.calls).toEqual([[`b`, false]]);
        // The first read lands (its promise chain settles) before the clock asks again.
        for (let turn = 0; turn < 5; turn += 1) {
            await Promise.resolve();
        }
        jest.advanceTimersByTime(1_000);
        expect(source.read.mock.calls).toEqual([[`b`, false], [`b`, false]]);
    } finally {
        jest.useRealTimers();
    }
});

it(`shares the query with a second rail, ignores equal rosters and keeps polling when the first closes`, async () => {
    const source = sourceOf();
    source.read.mockResolvedValue({ needsYou: 1 });
    const first = inSetup(() => useHomeAttention({}, seam(source)));
    const second = inSetup(() => useHomeAttention({ everyMs: 45_000, skip: () => `b` }, seam(source)));
    stop = second.stop;
    await waitFor(() => expect(second.result.value.get(`a`)?.needsYou).toBe(1));
    expect(second.result.value.has(`b`)).toBe(false);
    source.sandboxes.value = [box(`a`), box(`b`)];
    await nextTick();
    expect(source.read).toHaveBeenCalledTimes(2);
    queryClient.setQueryData(attentionKey(sandboxScopeOf(`a`)), { needsYou: 9, working: 2 });
    await waitFor(() => expect(second.result.value.get(`a`)?.needsYou).toBe(9));
    expect(first.result.value.get(`a`)).toEqual(second.result.value.get(`a`));
    first.stop();
    source.reachable.value = true;
    await waitFor(() => expect(second.result.value.get(`a`)?.needsYou).toBe(1));
    expect(source.read.mock.calls.at(-1)).toEqual([`a`, true]);
});

it(`refreshes on focus at the remaining reader's pace and removes the last focus listener`, async () => {
    const source = sourceOf();
    source.sandboxes.value = [box(`a`)];
    source.read.mockResolvedValue({ needsYou: 1 });
    const slow = inSetup(() => useHomeAttention({ everyMs: 45_000 }, seam(source)));
    stop = slow.stop;
    const fast = inSetup(() => useHomeAttention({}, seam(source)));
    await waitFor(() => expect(fast.result.value.get(`a`)?.needsYou).toBe(1));
    fast.stop();
    await nextTick();
    const queryKey = attentionKey(sandboxScopeOf(`a`));
    await queryClient.invalidateQueries({ queryKey });
    source.read.mockResolvedValue({ needsYou: 2 });
    window.dispatchEvent(new Event(`focus`));
    await waitFor(() => expect(slow.result.value.get(`a`)?.needsYou).toBe(2));
    slow.stop();
    await queryClient.invalidateQueries({ queryKey });
    window.dispatchEvent(new Event(`focus`));
    await nextTick();
    expect(source.read).toHaveBeenCalledTimes(2);
});
