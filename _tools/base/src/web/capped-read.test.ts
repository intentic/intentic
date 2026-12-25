import { readCappedBytes, readCappedText } from "./capped-read.js";
import { streamedResponse } from "./capped-read.testing.js";

describe("readCappedBytes", () => {
    it("cuts a streamed body over the cap at the cap, says so, and stops pulling", async () => {
        const { response, pulled } = streamedResponse(100, 1000);
        expect(response.headers.get("content-length")).toBeNull();

        const read = await readCappedBytes(response, 2500);

        expect(read.truncated).toBe(true);
        expect(read.bytes.byteLength).toBe(2500);
        expect(pulled.cancelled).toBe(true);
        // The chunk that crossed the cap, and at most the one the stream queued ahead of it.
        expect(pulled.count).toBeLessThanOrEqual(4);
    });

    test.each([["under", 5000], ["of exactly", 3000]])("returns a body %s the cap whole", async (_which, cap) => {
        const { response, pulled } = streamedResponse(3, 1000, 0x62);
        expect(await readCappedBytes(response, cap)).toEqual({ bytes: new Uint8Array(3000).fill(0x62), truncated: false });
        expect(pulled.cancelled).toBe(false);
    });

    it("reads an absent body as empty", async () => {
        expect(await readCappedBytes(new Response(null, { status: 204 }), 10)).toEqual({ bytes: new Uint8Array(), truncated: false });
    });
});

test("readCappedText decodes what was kept as UTF-8, and says when more was left", async () => {
    expect(await readCappedText(new Response("zł€"), 100)).toEqual({ text: "zł€", truncated: false });
    expect(await readCappedText(streamedResponse(10, 100).response, 250)).toEqual({ text: "a".repeat(250), truncated: true });
});

test("a time limit stops the reading and keeps what arrived, marked truncated", async () => {
    jest.useFakeTimers();
    try {
        // A chunk every 20 ms, forever.
        const body = new ReadableStream<Uint8Array>({
            pull: (controller) => {
                jest.setSystemTime(Date.now() + 20);
                controller.enqueue(new Uint8Array(10));
            },
        });
        const read = await readCappedBytes(new Response(body), 1_000_000, { timeoutMs: 50 });
        expect(read.truncated).toBe(true);
        expect(read.bytes.byteLength).toBeGreaterThan(0);
        expect(read.bytes.byteLength).toBeLessThan(100);
    } finally {
        jest.useRealTimers();
    }
});
