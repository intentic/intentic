import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, type EffectScope, nextTick, ref, watch } from "vue";
import { pauseFor, useQueryPace } from "./queryPace";

// When the board reads what the field holds: after the letter is painted, never in the task that typed it, and not in the
// middle of a word on a board that is slow to answer.

let scope: EffectScope;
beforeEach(() => {
    jest.useFakeTimers();
    scope = effectScope();
});
afterEach(() => {
    scope.stop();
    jest.useRealTimers();
});

// A board, and every word it was asked for.
const board = () => {
    const typed = ref(``);
    const read: string[] = [];
    const { asked, catchUp } = scope.run(() => {
        const pace = useQueryPace(typed);
        watch(pace.asked, (words) => read.push(words));
        return pace;
    })!;
    expect(asked.value).toBe(``);
    return { typed, read, catchUp };
};

it(`waits about as long as a reading takes, not at all where that is nothing, and never so long it seems stuck`, () => {
    expect([pauseFor(0), pauseFor(14), pauseFor(60), pauseFor(900)]).toEqual([0, 0, 60, 220]);
});

it(`leaves the letter to be painted first, and reads the words a moment later`, async () => {
    const { typed, read } = board();
    typed.value = `se`;
    await nextTick();
    expect(read).toEqual([]);
    await advanceTimersByTimeAsync(120);
    expect(read).toEqual([`se`]);
});

it(`reads a word typed in one go once, as it was left`, async () => {
    const { typed, read } = board();
    for (const words of [`s`, `se`, `sea`, `sear`]) {
        typed.value = words;
        await advanceTimersByTimeAsync(20);
    }
    expect(read).toEqual([]);
    await advanceTimersByTimeAsync(120);
    expect(read).toEqual([`sear`]);
});

it(`does not wait for typing to pause where the field was emptied`, async () => {
    const { typed, read } = board();
    typed.value = `sea`;
    await advanceTimersByTimeAsync(120);
    typed.value = ``;
    // The frame that empties the field, and nothing after it.
    await advanceTimersByTimeAsync(20);
    expect(read).toEqual([`sea`, ``]);
});

it(`reads the words at once for a key that acts on them, and not again after`, async () => {
    const { typed, read, catchUp } = board();
    typed.value = `sea`;
    catchUp();
    await nextTick();
    expect(read).toEqual([`sea`]);
    await advanceTimersByTimeAsync(300);
    expect(read).toEqual([`sea`]);
});

it(`reads nothing once the board is gone`, async () => {
    const { typed, read } = board();
    typed.value = `sea`;
    scope.stop();
    await advanceTimersByTimeAsync(300);
    expect(read).toEqual([]);
});
