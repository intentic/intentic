import type { CdpParams, CdpSession } from "./cdp.js";
import { captureScreenshot, evaluateWithin } from "./measure.js";
import { BrowserError, BrowserTimeoutError } from "./types.js";

/* Screenshots, scripts and their deadlines at the CDP boundary: what is asked of the browser and how its answers are
   read. The browser is a scripted session that records every call and answers from a table by method. */

interface Call {
    readonly method: string;
    readonly params: CdpParams;
    readonly timeoutMs: number | undefined;
}

// A PNG header of the given size: the signature, then IHDR's length, type, width and height.
const pngOf = (width: number, height: number): Buffer => {
    const header = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
    header.writeUInt32BE(13, 8);
    header.write("IHDR", 12);
    header.writeUInt32BE(width, 16);
    header.writeUInt32BE(height, 20);
    return header;
};

const scripted = (answers: Readonly<Record<string, (params: CdpParams) => CdpParams>>) => {
    const calls: Call[] = [];
    const session: CdpSession = {
        send: async <T,>(method: string, params: CdpParams = {}, timeoutMs?: number): Promise<T> => {
            calls.push({ method, params, timeoutMs });
            const answer = answers[method];
            if (answer === undefined) {
                throw new BrowserError(`unexpected ${method}`);
            }
            // SAFETY: each test's table answers what its method's caller reads.
            return answer(params) as T;
        },
        close: () => undefined,
    };
    return { session, calls };
};

test("a canvas is captured from the GPU's surface, clipped to it and shrunk to what a model reads whole", async () => {
    const { session, calls } = scripted({
        "Page.bringToFront": () => ({}),
        "Runtime.evaluate": () => ({ result: { type: "object", value: { x: 0, y: 40, width: 1920, height: 1080, dpr: 1.5, what: "canvas#game" } } }),
        "Page.captureScreenshot": () => ({ data: pngOf(1429, 804).toString("base64") }),
    });
    const shot = await captureScreenshot(session, "canvas");
    expect(calls.map((call) => call.method)).toEqual(["Page.bringToFront", "Runtime.evaluate", "Page.captureScreenshot"]);
    expect(String(calls[1]?.params["expression"])).toContain('document.querySelector("canvas")');
    const capture = calls[2]?.params;
    expect(capture).toMatchObject({ format: "png", fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 40, width: 1920, height: 1080 } });
    // 2880×1620 device pixels fitted to 1.15 megapixels: 1429 wide, so the browser scales by 1429/2880.
    expect(capture).toMatchObject({ clip: { scale: expect.closeTo(1429 / 2880, 5) } });
    expect(shot).toMatchObject({ width: 1429, height: 804, what: "canvas#game", cssWidth: 1920, cssHeight: 1080, devicePixelRatio: 1.5 });
});

test("a script that never settles is reported against its own deadline", async () => {
    const session: CdpSession = {
        send: async (method) => await Promise.reject(new BrowserTimeoutError(`The page did not answer "${method}" within 13s.`)),
        close: () => undefined,
    };
    await expect(evaluateWithin(session, "new Promise(() => {})", 8000)).rejects.toThrow("The script did not finish within 8 s.");
});
