import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { followReturn, forgetReturns, RETURN_PATIENCE, type ReturnAt, type ReturnOptions } from "./followReturn";

afterEach(() => {
    forgetReturns();
    jest.useRealTimers();
});

type End = `landed` | `unmoved`;
const following = (landed: ReturnOptions<End>[`landed`], over: Partial<ReturnOptions<End>> = {}, up = true) => {
    const reachable = ref<boolean | undefined>(up);
    const moved = jest.fn((_at: ReturnAt): void => undefined);
    const follow = followReturn<End>({
        reachable: () => reachable.value,
        landed,
        moved,
        gaveUp: (at) => {
            throw new Error(`gave up ${at.phase}`);
        },
        work: `silent`,
        ...over,
    });
    let ending: string | undefined;
    void follow.ended.then(
        (end) => (ending = end),
        (error: Error) => (ending = error.message),
    );
    const phase = (): string | undefined => moved.mock.calls.at(-1)?.[0].phase;
    const go = async (now: boolean | undefined): Promise<void> => {
        reachable.value = now;
        await nextTick();
    };
    return { follow, moved, phase, go, ending: () => ending };
};
const reconnect = async (world: ReturnType<typeof following>): Promise<void> => {
    await world.go(false);
    await world.go(true);
};
const never = async (): Promise<undefined> => undefined;

test(`goes through the silence and the return, then ends on what answers`, async () => {
    jest.useFakeTimers();
    const answers: { now?: End } = {};
    const world = following(async () => answers.now, { work: `heard` });
    expect(world.phase()).toBe(`working`);
    world.follow.over();
    expect(world.phase()).toBe(`leaving`);
    await world.go(false);
    expect(world.phase()).toBe(`away`);
    await world.go(true);
    expect(world.phase()).toBe(`back`);
    await advanceTimersByTimeAsync(RETURN_PATIENCE.everyMs);
    expect(world.ending()).toBeUndefined();
    answers.now = `landed`;
    await advanceTimersByTimeAsync(RETURN_PATIENCE.everyMs);
    expect(world.ending()).toBe(`landed`);
});

test.each([
    [`leaving`, async (world: ReturnType<typeof following>) => world.follow.over()],
    [`away`, (world: ReturnType<typeof following>) => world.go(false)],
    [`back`, reconnect],
] as const)(`stops waiting on a phase that outlasts its patience: %s`, async (phase, reach) => {
    jest.useFakeTimers();
    const world = following(never);
    await reach(world);
    await advanceTimersByTimeAsync(RETURN_PATIENCE[phase] - 1);
    expect(world.ending()).toBeUndefined();
    await advanceTimersByTimeAsync(1);
    expect(world.ending()).toBe(`gave up ${phase}`);
});

test(`waits as long as the work takes, and starts the patience for a return over at each sign of it`, async () => {
    jest.useFakeTimers();
    const world = following(never, { work: `heard` });
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(world.ending()).toBeUndefined();
    // The page's own connection blinked mid-download.
    await reconnect(world);
    for (let line = 0; line < 5; line++) {
        await advanceTimersByTimeAsync(RETURN_PATIENCE.back - 1);
        world.follow.heard();
    }
    expect(world.ending()).toBeUndefined();
    await advanceTimersByTimeAsync(RETURN_PATIENCE.back);
    expect(world.ending()).toBe(`gave up back`);
});

// Another sandbox's connection says nothing of this one: its clock stands still, and it is picked up where it was.
test(`neither asks nor gives up while another sandbox is on screen`, async () => {
    jest.useFakeTimers();
    const landed = jest.fn(never);
    const world = following(landed, { work: `heard` });
    await world.go(undefined);
    world.follow.over();
    await advanceTimersByTimeAsync(60 * 60_000);
    expect(world.ending()).toBeUndefined();
    expect(landed).not.toHaveBeenCalled();
});

test(`a verdict arriving after a sandbox switch waits until that sandbox is on screen again`, async () => {
    const answer = Promise.withResolvers<End>();
    const landed = jest.fn(async (): Promise<End> => `landed`);
    landed.mockImplementationOnce(() => answer.promise);
    const world = following(landed);
    await reconnect(world);
    await world.go(undefined);
    answer.resolve(`landed`);
    await realYield();
    expect(world.ending()).toBe(undefined);
    await world.go(true);
    await world.follow.ended;
    expect(landed).toHaveBeenCalledTimes(2);
    expect(world.ending()).toBe(`landed`);
});

test(`a verdict from before another disconnect cannot end the new connection`, async () => {
    jest.useFakeTimers();
    const answer = Promise.withResolvers<End>();
    const landed = jest.fn(async (): Promise<End> => `landed`);
    landed.mockImplementationOnce(() => answer.promise);
    const world = following(landed);
    await reconnect(world);
    await reconnect(world);
    answer.resolve(`unmoved`);
    await realYield();
    expect(world.ending()).toBe(undefined);
    await advanceTimersByTimeAsync(RETURN_PATIENCE.everyMs);
    await world.follow.ended;
    expect(landed).toHaveBeenCalledTimes(2);
    expect(world.ending()).toBe(`landed`);
});

test(`stop remains terminal when an outstanding verdict answers`, async () => {
    jest.useFakeTimers();
    const answer = Promise.withResolvers<End>();
    const landed = jest.fn(() => answer.promise);
    const world = following(landed);
    await reconnect(world);
    world.follow.stop();
    const told = world.moved.mock.calls.length;
    answer.resolve(`landed`);
    await advanceTimersByTimeAsync(10 * 60_000);
    expect(world.ending()).toBe(undefined);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(world.moved).toHaveBeenCalledTimes(told);
    expect(jest.getTimerCount()).toBe(0);
});

test(`the work ending cannot discard a landing answer from the current connection`, async () => {
    const answer = Promise.withResolvers<End>();
    const landed = jest.fn(() => answer.promise);
    const world = following(landed, { work: `heard` });
    await reconnect(world);
    world.follow.over();
    answer.resolve(`landed`);
    await realYield();
    expect({ ending: world.ending(), asks: landed.mock.calls.length }).toEqual({ ending: `landed`, asks: 1 });
});

// A reload mid-return reads the state it opened into, on the clock it already had.
test(`goes on from where it stood before a reload, its patience still counting`, async () => {
    jest.useFakeTimers();
    const from: ReturnAt = { phase: `away`, work: `over`, wentDown: true, startedAt: Date.now() - 170_000, since: Date.now() - 170_000 };
    const world = following(never, { from }, false);
    expect(world.moved.mock.calls.at(-1)?.[0].since).toBe(from.since);
    await advanceTimersByTimeAsync(RETURN_PATIENCE.away - 170_000);
    expect(world.ending()).toBe(`gave up away`);
});

test(`goes on as back where giving up on a phase says so, and hears a return the connection did not`, async () => {
    jest.useFakeTimers();
    const landed = jest.fn(async (at: ReturnAt): Promise<End | undefined> => (at.phase === `back` ? `landed` : undefined));
    const stays = following(landed, { gaveUp: () => undefined, patience: { leaving: 1_000 } });
    stays.follow.over();
    await advanceTimersByTimeAsync(1_000);
    expect(stays.ending()).toBe(`landed`);

    // Asked while it is out of reach too, as a kind may want to be.
    const away = following(landed, { asksAway: true });
    await away.go(false);
    landed.mockClear();
    await advanceTimersByTimeAsync(RETURN_PATIENCE.everyMs);
    expect(landed).toHaveBeenCalledTimes(1);
    away.follow.answered();
    await advanceTimersByTimeAsync(0);
    expect(away.ending()).toBe(`landed`);
});
