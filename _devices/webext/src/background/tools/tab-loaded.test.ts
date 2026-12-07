import { untilTabLoaded, untilTabMoves, untilTabSettled } from "./tab-loaded.js";

/* `open` reads the page back once the tab says it has loaded, rather than after a fixed 600 ms that on a slow site read
   the page before it arrived (2026-10-20). Chrome's tab events are driven by hand. */

type Listener = (tabId: number, change: { status?: string; url?: string }) => void;

const fakeChrome = () => {
    const listeners = new Set<Listener>();
    Object.assign(globalThis, {
        chrome: { tabs: { onUpdated: { addListener: (listener: Listener) => listeners.add(listener), removeListener: (listener: Listener) => listeners.delete(listener) } } },
    });
    return { listeners, update: (tabId: number, change: { status?: string; url?: string }) => [...listeners].forEach((listener) => listener(tabId, change)) };
};

test("the wait ends on that tab's complete, not another tab's, nor its loading", async () => {
    const chrome = fakeChrome();
    let loaded: boolean | undefined;
    const waiting = untilTabLoaded(7, 5_000).then((value) => {
        loaded = value;
    });
    chrome.update(7, { status: "loading" });
    chrome.update(8, { status: "complete" });
    await Promise.resolve();
    expect(loaded).toBeUndefined();
    chrome.update(7, { status: "complete" });
    await waiting;
    expect(loaded).toBe(true);
    // Its listener is gone with it.
    expect(chrome.listeners.size).toBe(0);
});

test("a page that never completes is read as it stands at the cap", async () => {
    const chrome = fakeChrome();
    expect(await untilTabLoaded(7, 30)).toBe(false);
    expect(chrome.listeners.size).toBe(0);
});

// After an action the tab may be loading a page the action started, or not navigating at all.
test("a tab that is not loading has settled at once, and a loading one when it completes", async () => {
    const events = fakeChrome();
    const statuses = new Map([
        [7, "complete"],
        [8, "loading"],
    ]);
    Object.assign(chrome.tabs, { get: async (id: number) => ({ id, status: statuses.get(id) }) });
    expect(await untilTabSettled(7, 5_000)).toBe(true);
    expect(events.listeners.size).toBe(0);

    let settled: boolean | undefined;
    const waiting = untilTabSettled(8, 5_000).then((value) => {
        settled = value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBeUndefined();
    events.update(8, { status: "complete" });
    await waiting;
    expect(settled).toBe(true);
    expect(events.listeners.size).toBe(0);
});

// After an action whose page gave no answer, the tab is looked at once it begins to move, not after a fixed pause.
test("an action's navigation is waited for only until Chrome says the tab began to move", async () => {
    const events = fakeChrome();
    Object.assign(chrome.tabs, { get: async (id: number) => ({ id, status: "complete", url: "https://chatgpt.com/" }) });
    let moved: boolean | undefined;
    const waiting = untilTabMoves(7, "https://chatgpt.com/", 60_000).then((value) => {
        moved = value;
    });
    await Promise.resolve();
    await Promise.resolve();
    // Another tab, and this one's title, are not this tab moving.
    events.update(8, { status: "loading" });
    events.update(7, { url: "https://chatgpt.com/" });
    await Promise.resolve();
    expect(moved).toBeUndefined();
    // A single-page app's route.
    events.update(7, { url: "https://chatgpt.com/c/123" });
    await waiting;
    expect(moved).toBe(true);
    expect(events.listeners.size).toBe(0);
});

test("a tab already loading, or already elsewhere, has moved at once; one that never moves is looked at after the cap", async () => {
    const events = fakeChrome();
    const tabs = new Map([
        [7, { status: "loading", url: "https://app.example/" }],
        [8, { status: "complete", url: "https://app.example/next" }],
        [9, { status: "complete", url: "https://app.example/" }],
    ]);
    Object.assign(chrome.tabs, { get: async (id: number) => ({ id, ...tabs.get(id) }) });
    expect(await untilTabMoves(7, "https://app.example/", 60_000)).toBe(true);
    expect(await untilTabMoves(8, "https://app.example/", 60_000)).toBe(true);
    expect(await untilTabMoves(9, "https://app.example/", 30)).toBe(false);
    expect(events.listeners.size).toBe(0);
});
