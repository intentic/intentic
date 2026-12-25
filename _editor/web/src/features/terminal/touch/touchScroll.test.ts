import { type TouchPoint, touchScroll } from "./touchScroll";

// Pins the finger on a terminal: rows follow it, a flick carries on and slows, a touch stops it, sideways is nothing, and
// two fingers pinch.

const ROW = 16;

const stage = (scroll: (rows: number) => boolean = () => true) => {
    const rows: number[] = [];
    const pinches: number[] = [];
    let frame: ((now: number) => void) | undefined;
    let now = 0;
    const touch = touchScroll({
        rowHeight: () => ROW,
        scroll: (by) => {
            rows.push(by);
            return scroll(by);
        },
        pinchStart: () => undefined,
        pinch: (ratio) => pinches.push(ratio),
        frame: (run) => {
            frame = run;
            return () => (frame = undefined);
        },
    });
    const at = (clientY: number, clientX = 100, pointerId = 1): TouchPoint => ({ pointerId, clientX, clientY, timeStamp: now });
    return {
        touch,
        at,
        pinches,
        scrolled: () => rows.reduce((sum, by) => sum + by, 0),
        // Drags straight from one height to another in ten steps over `ms`.
        drag: (from: number, to: number, ms: number) => {
            touch.down(at(from));
            for (let step = 1; step <= 10; step += 1) {
                now += ms / 10;
                touch.move(at(from + ((to - from) * step) / 10));
            }
        },
        coasting: () => frame !== undefined,
        // Runs frames until the coast ends; answers how many it took.
        coast: (limit = 1000) => {
            let frames = 0;
            while (frame !== undefined && frames < limit) {
                const run = frame;
                frame = undefined;
                now += 16;
                frames += 1;
                run(now);
            }
            return frames;
        },
    };
};

describe(`a finger on the terminal`, () => {
    it(`shows older rows as it is drawn down, one per row's height, and newer as it goes up`, () => {
        const held = stage();
        held.drag(100, 100 + 10 * ROW + 20, 400);
        expect(held.scrolled()).toBeLessThanOrEqual(-9);
        expect(held.scrolled()).toBeGreaterThanOrEqual(-11);
        const up = stage();
        up.drag(400, 400 - 10 * ROW - 20, 400);
        expect(up.scrolled()).toBeGreaterThanOrEqual(9);
    });

    it(`carries on after a flick and comes to rest`, () => {
        const flick = stage();
        flick.drag(100, 260, 80);
        const byHand = flick.scrolled();
        flick.touch.up(flick.at(260));
        const frames = flick.coast();
        expect(flick.scrolled()).toBeLessThan(byHand - 10);
        expect(frames).toBeLessThan(200);
        expect(flick.coasting()).toBe(false);
    });

    it(`is stopped by the next touch, which is then no tap`, () => {
        const flick = stage();
        flick.drag(100, 260, 80);
        expect(flick.touch.caught()).toBe(false);
        flick.touch.up(flick.at(260));
        flick.coast(3);
        flick.touch.down(flick.at(200));
        expect([flick.coasting(), flick.touch.caught()]).toEqual([false, true]);
        flick.touch.up(flick.at(200));
        flick.touch.down(flick.at(200));
        expect(flick.touch.caught()).toBe(false);
    });

    it(`stops coasting where there is no further to go`, () => {
        const end = stage(() => false);
        end.drag(100, 260, 80);
        end.touch.up(end.at(260));
        expect(end.coast()).toBeLessThan(5);
    });

    it(`does nothing for a sideways swipe, or for a finger the browser took`, () => {
        const sideways = stage();
        sideways.touch.down(sideways.at(100, 100));
        sideways.touch.move(sideways.at(104, 160));
        sideways.touch.move(sideways.at(220, 170));
        sideways.touch.up(sideways.at(220, 170));
        expect([sideways.scrolled(), sideways.coasting()]).toEqual([0, false]);
        const taken = stage();
        taken.drag(100, 260, 80);
        taken.touch.cancel(taken.at(260));
        expect(taken.coasting()).toBe(false);
    });

    it(`pinches with two, scrolling nothing`, () => {
        const pinch = stage();
        pinch.touch.down(pinch.at(100, 100, 1));
        pinch.touch.down(pinch.at(200, 100, 2));
        pinch.touch.move(pinch.at(300, 100, 2));
        expect(pinch.pinches).toEqual([2]);
        // The finger left behind drags nothing: it was never put down to scroll.
        pinch.touch.up(pinch.at(300, 100, 2));
        pinch.touch.move(pinch.at(400, 100, 1));
        expect(pinch.scrolled()).toBe(0);
    });
});
