import "@intentic/testing/dom";
import { nextTick, ref, shallowRef } from "vue";

const reread = jest.fn();
jest.doMock("../../lib/pushInvalidation", () => ({ invalidatePushedQueries: async () => reread() }));
jest.doMock("./landing", () => ({ landingNow: ref(true) }));
const chat = (run?: string) => ({ turn: { liveRun: ref(run) } });
const [first, second] = [chat(`r1`), chat()];
jest.doMock("../conversations/run/useChat", () => ({ useChat: () => ({ conversations: shallowRef([first, second]) }) }));

const { rereadAsTurnsEnd } = await import("./turnEndRefresh");

// With as many turns running after as before, a count of them hears neither ending.
it(`reads the review again when a turn ends, whatever starts in the same moment`, async () => {
    jest.useFakeTimers();
    rereadAsTurnsEnd();
    const readsAfter = async (change: () => void): Promise<number> => {
        reread.mockReset();
        change();
        await nextTick();
        jest.advanceTimersByTime(5_000);
        return reread.mock.calls.length;
    };
    expect(await readsAfter(() => (second.turn.liveRun.value = `r2`))).toBe(0);
    expect(await readsAfter(() => (first.turn.liveRun.value = `r3`))).toBe(1);
    expect(
        await readsAfter(() => {
            first.turn.liveRun.value = undefined;
            second.turn.liveRun.value = `r4`;
        }),
    ).toBe(1);
    jest.useRealTimers();
});
