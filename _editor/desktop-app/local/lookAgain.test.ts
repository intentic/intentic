import { lookAgainWhileSeen, type Page } from "./lookAgain";

// When the sandbox face looks again: at once on the network or the reader coming back, on a clock only while seen.
// Against a page whose events and clock the test moves by hand, so nothing waits on real time.

const pageOf = (start: { visible: boolean }) => {
    const state = { ...start };
    let heard: ((why: `online` | `focus` | `visibility`) => void) | undefined;
    const clocks: { ms: number; run: () => void; stopped: boolean }[] = [];
    const page: Page = {
        visible: () => state.visible,
        follow: (listener) => {
            heard = listener;
            return () => {
                heard = undefined;
            };
        },
        every: (run, ms) => {
            const clock = { ms, run, stopped: false };
            clocks.push(clock);
            return () => {
                clock.stopped = true;
            };
        },
    };
    const running = () => clocks.filter((clock) => !clock.stopped);
    return {
        page,
        running,
        tick: () => running().forEach((clock) => clock.run()),
        say: (why: `online` | `focus` | `visibility`, next?: { visible: boolean }) => {
            Object.assign(state, next);
            heard?.(why);
        },
    };
};

describe(`lookAgainWhileSeen`, () => {
    it(`keeps no clock while the window is out of sight, and looks at once when it is back`, () => {
        const looks: number[] = [];
        const { page, running, say } = pageOf({ visible: false });
        const stop = lookAgainWhileSeen(() => looks.push(1), 30_000, page);
        expect(running()).toHaveLength(0);
        say(`visibility`, { visible: true });
        expect(looks).toHaveLength(1);
        expect(running().map((clock) => clock.ms)).toEqual([30_000]);
        say(`visibility`, { visible: false });
        expect(looks).toHaveLength(1);
        expect(running()).toHaveLength(0);
        stop();
    });

    it(`looks at once when the network comes back, even out of sight`, () => {
        const looks: number[] = [];
        const { page, say } = pageOf({ visible: false });
        const stop = lookAgainWhileSeen(() => looks.push(1), 30_000, page);
        say(`online`);
        expect(looks).toHaveLength(1);
        stop();
    });

    it(`looks on its clock while seen, and nothing after the stop`, () => {
        const looks: number[] = [];
        const { page, running, tick, say } = pageOf({ visible: true });
        const stop = lookAgainWhileSeen(() => looks.push(1), 30_000, page);
        tick();
        expect(looks).toHaveLength(1);
        stop();
        expect(running()).toHaveLength(0);
        say(`focus`);
        expect(looks).toHaveLength(1);
    });
});
