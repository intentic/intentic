import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { allPresented, presented } from "./presented";

// Stands in for the engine's own, which has nothing to draw here. It is listened to once, for good.
let draws: (surface: Element) => void = () => {};

const menu = (words: string): HTMLElement => {
    const surface = document.createElement(`div`);
    surface.innerHTML = `<p>${words}</p>`;
    document.body.append(surface);
    return surface;
};

const after = async (ms: number): Promise<void> => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
};

beforeEach(() => {
    jest.useFakeTimers();
    stubGlobal(
        `PerformanceObserver`,
        class {
            static readonly supportedEntryTypes = [`element`];
            constructor(told: (entries: { getEntries: () => readonly { element: Element | null }[] }) => void) {
                draws = (surface) => told({ getEntries: () => [{ element: surface.firstElementChild }] });
            }
            observe(): void {}
        },
    );
});

afterEach(() => {
    jest.useRealTimers();
    document.body.replaceChildren();
    unstubAllGlobals();
});

it(`waits for the surface's own words, however often it is asked about, and not for ever`, async () => {
    const [surface, other] = [menu(`History`), menu(`Elsewhere`)];
    const seen: string[] = [];
    void presented(surface).then(() => seen.push(`first`));
    void presented(surface).then(() => seen.push(`second`));
    void presented(other).then(() => seen.push(`other`));
    // As long as two frames may take, and short of the longest it would wait unanswered.
    await after(300);
    expect(seen).toEqual([]);
    draws(surface);
    await after(0);
    expect(seen).toEqual([`first`, `second`]);
    await after(100);
    expect(seen).toEqual([`first`, `second`, `other`]);
});

// A picture says nothing itself: a hole was cut over one that was not on screen yet.
it(`waits for a picture by a word drawn with it, and leaves none behind`, async () => {
    const stage = document.createElement(`main`);
    stage.append(document.createElement(`canvas`));
    document.body.append(stage);
    let isSeen = false;
    void allPresented(stage).then(() => (isSeen = true));
    await after(300);
    expect([isSeen, stage.textContent]).toEqual([false, `·`]);
    draws(stage);
    await after(0);
    await after(0);
    expect([isSeen, stage.textContent]).toEqual([true, ``]);
});
