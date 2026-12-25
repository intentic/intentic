import "@intentic/testing/dom";
import { browserHost } from "./browserHost";

// What was dropped, as a page hears of it: names and bytes, and never where.
const FILES = { length: 1, 0: new File([`%PDF`], `scan.pdf`) } as unknown as FileList;

const bridged = globalThis as { chrome?: unknown; __INTENTIC_DROPPED__?: () => void };
afterEach(() => {
    delete bridged.chrome;
    delete bridged.__INTENTIC_DROPPED__;
});

it(`hands the app the dropped files themselves where the engine says to it alone where they are, and nowhere else`, () => {
    const post = jest.fn();
    bridged.chrome = { webview: { postMessageWithAdditionalObjects: post } };
    browserHost().drop(FILES);
    // The words the app listens for (src-tauri/src/browser/drops.rs `SAID`).
    expect(post.mock.calls).toEqual([[`{"intentic":"browser-drop"}`, FILES]]);

    delete bridged.chrome;
    expect(() => browserHost().drop(FILES)).not.toThrow();
});

it(`says only that they are the app's to open to an engine that knows where they are`, () => {
    const dropped = jest.fn();
    bridged.__INTENTIC_DROPPED__ = dropped;
    browserHost().drop(FILES);
    expect(dropped.mock.calls).toEqual([[]]);
});
