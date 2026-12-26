import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { h, nextTick, withDirectives } from "vue";
import { Button, vAction } from "@intentic/ui";
import { createPressLock, firePress, type PressState } from "@intentic/ui/press";
import { mounting } from "../../testing/mounting";

/* What a control does between a click and its answer: one press lock shared by Button and `v-action`, so a slow press runs
   once however often it is clicked, and a wait is drawn only when it is long enough to see. */

const mount = mounting();

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

const watched = () => {
    const states: PressState[] = [];
    return { states, lock: createPressLock((state) => states.push({ ...state })) };
};
const FREE = { locked: false, working: false };
const LOCKED = { locked: true, working: false };
const WORKING = { locked: true, working: true };

it(`locks in the same tick as the press, and draws nothing for a wait short enough to read as instant`, async () => {
    const { states, lock } = watched();
    const work = Promise.withResolvers<void>();
    lock.hold(work.promise);
    // Not after a microtask or next frame: a second click must find the control already locked.
    expect(states).toEqual([LOCKED]);
    await advanceTimersByTimeAsync(199);
    work.resolve();
    await advanceTimersByTimeAsync(1_000);
    expect(states).toEqual([LOCKED, FREE]);
});

it(`shows a longer wait, holds it long enough to be seen, and stays locked for work that arrives meanwhile`, async () => {
    const { states, lock } = watched();
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    lock.hold(first.promise);
    await advanceTimersByTimeAsync(200);
    expect(states.at(-1)).toEqual(WORKING);
    first.resolve();
    await advanceTimersByTimeAsync(10);
    // A visibly spinning control must not answer a second press.
    expect(states.at(-1)).toEqual(WORKING);
    lock.hold(second.promise);
    await advanceTimersByTimeAsync(1_000);
    expect(states.at(-1)).toEqual(WORKING);
    second.resolve();
    await advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toEqual(FREE);
});

it(`releases the lock when the work fails, so a retry is possible`, async () => {
    const { states, lock } = watched();
    lock.hold(Promise.reject(new Error(`nope`)));
    await advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toEqual(FREE);
});

it(`stays disposed when late work tries to take the lock again`, async () => {
    const { states, lock } = watched();
    lock.hold(Promise.resolve());
    lock.dispose();
    lock.hold(Promise.resolve());
    await advanceTimersByTimeAsync(1_000);
    expect(states).toEqual([LOCKED]);
});

it(`waits on every handler a template stacked on one click, and on none that is sync`, () => {
    expect(firePress(() => undefined, new Event(`click`))).toBeUndefined();
    expect(firePress([() => undefined, () => Promise.resolve()], new Event(`click`))).toBeInstanceOf(Promise);
});

it.each([
    [`a Button`, (press: () => unknown) => h(Button, { label: `Approve`, onClick: press })],
    // `withDirectives` rather than a template string: the runtime compiler is not in this build.
    [`a hand-styled control under v-action`, (press: () => unknown) => withDirectives(h(`button`, `Sign out`), [[vAction, press]])],
])(`runs a slow press of %s once however often it is clicked, and a quick one each time`, async (_which, drawn) => {
    let work: PromiseWithResolvers<void> | undefined;
    const press = jest.fn(() => work?.promise);
    const button = mount({ render: () => drawn(press) }).querySelector(`button`)!;
    const click = async (): Promise<void> => {
        button.click();
        await nextTick();
    };
    await click();
    await click();
    expect(press).toHaveBeenCalledTimes(2);

    work = Promise.withResolvers<void>();
    await click();
    await click();
    expect(press).toHaveBeenCalledTimes(3);
    work.resolve();
    await advanceTimersByTimeAsync(0);
    work = undefined;
    await click();
    expect(press).toHaveBeenCalledTimes(4);
});
