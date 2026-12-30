import { freshImport } from "@intentic/testing/bun";
import { splitTarget, targetOf } from "./rewrite";

beforeAll(async () => {
    await import("./frame");
});

// The frame runs whatever page it is handed, so only its viewer may hand it one: its parent window, from the frame's own
// address, while the sandbox keeps the frame's origin opaque.
it(`takes the page from the viewer that holds the frame, and from nobody else`, () => {
    const [viewer, stranger] = [0, 1].map(() => document.body.appendChild(document.createElement(`iframe`)).contentWindow);
    const hand = (text: string, from: { source: Window | null | undefined; origin: string }): string | undefined => {
        const data = { entry: `index.html`, files: [{ path: `index.html`, type: `text/html`, bytes: Uint8Array.from(Buffer.from(`<p>${text}</p>`)) }] };
        window.dispatchEvent(new MessageEvent(`message`, { data, source: from.source ?? null, origin: from.origin }));
        return document.querySelector(`p`)?.textContent ?? undefined;
    };
    const { origin } = window.location;
    // Not framed at all, then framed without the sandbox.
    expect(hand(`unframed`, { source: window, origin })).toBeUndefined();
    Object.defineProperty(window, `parent`, { configurable: true, value: viewer });
    expect(hand(`unsandboxed`, { source: viewer, origin })).toBeUndefined();
    Object.defineProperty(window, `origin`, { configurable: true, value: `null` });
    expect(hand(`other origin`, { source: viewer, origin: `https://other.test` })).toBeUndefined();
    expect(hand(`other window`, { source: stranger, origin })).toBeUndefined();
    expect(hand(`the page`, { source: viewer, origin })).toBe(`the page`);
    // Once, so a later message cannot swap it.
    expect(hand(`another`, { source: viewer, origin })).toBe(`the page`);
});

it(`leaves a page's own sections to the browser, asks the viewer for another page, and opens a tab only for a link out`, async () => {
    const viewer = window.parent;
    await freshImport(`./frame`, import.meta.url);
    const html = `<a id="far" href="#there">1</a><a id="top" href="#">2</a><a id="none" href="">3</a><a id="page" href="two.html#low">4</a><a id="out" href="https://example.test/">5</a>`;
    const files = [`index.html`, `two.html`].map((path) => ({ path, type: `text/html`, bytes: Uint8Array.from(Buffer.from(html)) }));
    window.dispatchEvent(new MessageEvent(`message`, { data: { entry: `index.html`, files }, source: viewer, origin: window.location.origin }));
    const asked: unknown[] = [];
    viewer.postMessage = (...message: unknown[]) => void asked.push(message);
    window.open = (url) => {
        asked.push(url);
        return null;
    };
    // Whether the browser is left to follow the link.
    const follows = (id: string): boolean => document.getElementById(id)?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, cancelable: true })) ?? false;
    expect([`far`, `top`, `none`].map(follows)).toEqual([true, true, false]);
    expect(asked).toEqual([]);
    expect([`page`, `out`].map(follows)).toEqual([false, false]);
    expect(asked).toEqual([[{ openPage: `two.html#low` }, window.location.origin], `https://example.test/`]);
});

it(`draws a page whose own name holds a #, and names one in a link to it`, async () => {
    const viewer = window.parent;
    await freshImport(`./frame`, import.meta.url);
    const page = { path: `C# 100%.html`, type: `text/html`, bytes: Uint8Array.from(Buffer.from(`<a href="C%23%20100%25.html#end">again</a>`)) };
    const asked: unknown[] = [];
    viewer.postMessage = (request: unknown) => void asked.push(request);
    window.dispatchEvent(new MessageEvent(`message`, { data: { entry: targetOf(page.path), files: [page] }, source: viewer, origin: window.location.origin }));
    document.querySelector(`a`)?.click();
    expect(asked).toEqual([{ openPage: targetOf(page.path, `#end`) }]);
    expect(splitTarget(targetOf(page.path, `#end`))).toEqual({ path: page.path, hash: `#end` });
});
