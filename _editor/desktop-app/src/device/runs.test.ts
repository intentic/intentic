import "@intentic/testing/dom";
import { nextTick } from "vue";

// A parked setup goes on once the window's own run has ended: told by the run's end, not found by a look on a clock.

// The kit's device readout (reached through ./machine) asks media queries at import; nothing here is about the screen.
Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});
const { activeRun, noneRunning } = await import("./runs");

describe(`noneRunning`, () => {
    afterEach(() => {
        activeRun.value = undefined;
    });

    it(`settles at once when nothing runs`, async () => {
        await expect(noneRunning()).resolves.toBeUndefined();
    });

    it(`settles as the running one ends, and not before`, async () => {
        activeRun.value = `setup`;
        let settled = false;
        const waiting = noneRunning().then(() => {
            settled = true;
        });
        await nextTick();
        expect(settled).toBe(false);
        activeRun.value = undefined;
        await waiting;
        expect(settled).toBe(true);
    });
});
