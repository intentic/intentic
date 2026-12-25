import { type SeenPage, seenBackstop, type Teller } from "../background.js";

// A page and a window a test can hide, show and bring back online.
const places = () => {
    const listeners = new Map<string, Set<() => void>>();
    const teller: Teller = {
        addEventListener: (type, listener) => void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
        removeEventListener: (type, listener) => void listeners.get(type)?.delete(listener),
    };
    const page: SeenPage & { visibilityState: DocumentVisibilityState } = { ...teller, visibilityState: `visible` };
    const tell = (type: string): void => {
        for (const listener of listeners.get(type) ?? []) {
            listener();
        }
    };
    return {
        places: { page, window: teller },
        hide: (): void => {
            page.visibilityState = `hidden`;
            tell(`visibilitychange`);
        },
        show: (): void => {
            page.visibilityState = `visible`;
            tell(`visibilitychange`);
        },
        online: (): void => tell(`online`),
        heard: (): number => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    };
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
});
afterEach(() => {
    jest.useRealTimers();
});

// A badge's backstop read answers to the page: nobody looking, nothing read.
test(`a backstop reads every interval while the page is seen, and once it is shown again only if a read fell due unseen`, () => {
    const page = places();
    let reads = 0;
    let last = 0;
    const read = (): void => {
        reads += 1;
        last = Date.now();
    };
    const backstop = seenBackstop(1_000, read, () => last, page.places);
    jest.advanceTimersByTime(2_000);
    expect(reads).toBe(2);
    page.hide();
    jest.advanceTimersByTime(400);
    page.show();
    expect(reads).toBe(2);
    page.hide();
    jest.advanceTimersByTime(5_000);
    expect(reads).toBe(2);
    page.show();
    expect(reads).toBe(3);
    jest.advanceTimersByTime(1_000);
    expect(reads).toBe(4);
    page.online();
    expect(reads).toBe(5);

    backstop.dispose();
    expect(page.heard()).toBe(0);
    jest.advanceTimersByTime(5_000);
    expect(reads).toBe(5);
});
