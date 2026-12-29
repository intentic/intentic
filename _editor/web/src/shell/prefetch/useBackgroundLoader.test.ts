import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ref } from "vue";
import type { WarmTask } from "./warmPlan";

// The loop as the app runs it: the real gates and the real change feed, on the document's own visibility. Only what it
// would read is a stand-in, a card whose transcript every settling turn makes stale, which is what a busy board is.

// Before the modules load: what says the window is left alone arms its clock as it does.
jest.useFakeTimers();
const reachable = ref(true);
jest.doMock(`../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable }) }));
jest.doMock(`../../models/conversations/run/useChat`, () => ({ useChat: () => ({ conversations: ref([]) }) }));
const reads = jest.fn();
const stale = ref(true);
const transcript: WarmTask = {
    key: `agent:a1:transcript`,
    band: `near`,
    have: () => !stale.value,
    cached: () => true,
    read: async () => {
        reads();
        stale.value = false;
    },
};
jest.doMock(`./sources/agentsWarm`, () => ({ agentsWarmSource: () => [transcript] }));
for (const [file, name] of [
    [`changesWarm`, `changesWarmSource`],
    [`extensionsWarm`, `extensionsWarmSource`],
    [`railWarm`, `railWarmSource`],
    [`terminalsWarm`, `terminalsWarmSource`],
] as const) {
    jest.doMock(`./sources/${file}`, () => ({ [name]: () => [] }));
}

const { queryClient } = await import(`../../lib/queryPersistence`);
const { attend, UNATTENDED_AFTER_MS } = await import(`../../workbench/window/attended`);
const { startBackgroundLoader, stopBackgroundLoader } = await import(`./useBackgroundLoader`);

const see = (state: DocumentVisibilityState): void => {
    Object.defineProperty(document, `visibilityState`, { configurable: true, value: state });
    document.dispatchEvent(new Event(`visibilitychange`));
};
// A turn settles: the transcript is stale, and the cache says it moved, as an invalidation does.
const settleTurn = async (): Promise<void> => {
    stale.value = true;
    queryClient.setQueryData([`moved`], Math.random());
    await advanceTimersByTimeAsync(5_000);
};

beforeEach(async () => {
    attend();
    reads.mockClear();
    reachable.value = true;
    stale.value = true;
    see(`visible`);
    startBackgroundLoader();
    await advanceTimersByTimeAsync(1_000);
});
afterEach(() => {
    stopBackgroundLoader();
    see(`visible`);
    queryClient.clear();
});
afterAll(() => void jest.useRealTimers());

test(`a window in sight reads a transcript again each time a turn settles`, async () => {
    expect(reads).toHaveBeenCalledTimes(1);
    await settleTurn();
    await settleTurn();
    expect(reads).toHaveBeenCalledTimes(3);
});

test(`a hidden window reads nothing however much settles in it, and once for all of it when shown again`, async () => {
    see(`hidden`);
    for (let turn = 0; turn < 20; turn += 1) {
        await settleTurn();
    }
    expect(reads).toHaveBeenCalledTimes(1);
    see(`visible`);
    await advanceTimersByTimeAsync(1_000);
    expect(reads).toHaveBeenCalledTimes(2);
    await settleTurn();
    expect(reads).toHaveBeenCalledTimes(3);
});

test(`a window nobody has used for half an hour reads nothing until it is used again`, async () => {
    await advanceTimersByTimeAsync(UNATTENDED_AFTER_MS + 60_000);
    await settleTurn();
    expect(reads).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event(`focus`));
    await advanceTimersByTimeAsync(1_000);
    expect(reads).toHaveBeenCalledTimes(2);
});

test(`an unreachable daemon is asked nothing until it is back`, async () => {
    reachable.value = false;
    await settleTurn();
    expect(reads).toHaveBeenCalledTimes(1);
    reachable.value = true;
    await advanceTimersByTimeAsync(1_000);
    expect(reads).toHaveBeenCalledTimes(2);
});
