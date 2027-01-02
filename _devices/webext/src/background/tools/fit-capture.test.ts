import { fitCapture } from "./fit-capture.js";

// A minimal PNG header (signature + IHDR with width/height); no image body needed for the fast-path header check.
const pngHeaderBase64 = (width: number, height: number): string => {
    const bytes = new Uint8Array(32);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    return Buffer.from(bytes).toString("base64");
};

test("a PNG whose IHDR dimensions already fit returns its base64 without decoding an ImageBitmap", async () => {
    const b64 = pngHeaderBase64(800, 600);
    const origFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = Object.assign(
        async (...args: Parameters<typeof fetch>) => {
            fetched += 1;
            return await origFetch(...args);
        },
        { preconnect: origFetch.preconnect },
    );
    try {
        expect(await fitCapture(`data:image/png;base64,${b64}`)).toBe(b64);
        expect(fetched).toBe(0);
    } finally {
        globalThis.fetch = origFetch;
    }
});
