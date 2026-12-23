import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { presented } from "./presented";

// Stands in for the engine's own, which has nothing to draw here. It is listened to once, for good.
let hear: ((elements: readonly Element[]) => void) | undefined;
const engine = () => {
    const Observer = class {
        static readonly supportedEntryTypes = [`element`];
        constructor(told: (entries: { getEntries: () => readonly { element: Element }[] }) => void) {
            hear = (elements) => told({ getEntries: () => elements.map((element) => ({ element })) });
        }
        observe(): void {}
    };
    stubGlobal(`PerformanceObserver`, Observer);
    return { draws: (...elements: readonly Element[]) => hear?.(elements) };
};

const menu = (...rows: readonly string[]): HTMLElement => {
    const surface = document.createElement(`div`);
    surface.append(
        ...rows.map((text) => {
            const row = document.createElement(`p`);
            row.textContent = text;
            return row;
        }),
    );
    document.body.append(surface);
    return surface;
};

afterEach(() => {
    jest.useRealTimers();
    document.body.replaceChildren();
    unstubAllGlobals();
});

it(`waits for the surface's own words, not another's, and asks only for new ones the next time`, async () => {
    const { draws } = engine();
    const [surface, other] = [menu(`New tab`, `History`), menu(`Elsewhere`)];
    const seen: string[] = [];
    const first = presented(surface).then(() => seen.push(`menu`));
    void presented(other);
    draws(...other.children);
    await Promise.resolve();
    expect(seen).toEqual([]);
    draws(...surface.children);
    await first;
    expect(seen).toEqual([`menu`]);
    expect([...surface.children].map((row) => row.hasAttribute(`elementtiming`))).toEqual([true, true]);
    // Nothing new to be told of: two frames, and no wait for the engine's word.
    await presented(surface);
});

it(`waits as long for one that is asked about again before it is drawn`, async () => {
    const { draws } = engine();
    jest.useFakeTimers();
    const surface = menu(`History`);
    const seen: string[] = [];
    void presented(surface).then(() => seen.push(`first`));
    void presented(surface).then(() => seen.push(`second`));
    // As long as two frames may take, and short of the longest it would wait unanswered.
    for (const ms of [100, 100, 100]) {
        jest.advanceTimersByTime(ms);
        await Promise.resolve();
        await Promise.resolve();
    }
    expect(seen).toEqual([]);
    draws(...surface.children);
    await Promise.resolve();
    expect(seen).toEqual([`first`, `second`]);
});
