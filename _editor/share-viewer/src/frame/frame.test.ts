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
