import { createSseParser, parseSseText, type SseEvent, sseData, sseEvents, sseFrames } from "./sse.js";

const encoder = new TextEncoder();

const collect = async (frames: AsyncGenerator<string>): Promise<string[]> => {
    const seen: string[] = [];
    for await (const frame of frames) {
        seen.push(frame);
    }
    return seen;
};

it("reassembles frames cut anywhere, inside a character too, and dispatches the one the stream ended inside", async () => {
    const bytes = encoder.encode(`data: {"a":"𐐀é"}\n\ndata: {"b":2}`);
    const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
            for (const byte of bytes) {
                controller.enqueue(Uint8Array.of(byte));
            }
            controller.close();
        },
    });
    expect(await collect(sseFrames(stream))).toEqual([`data: {"a":"𐐀é"}`, `data: {"b":2}`]);
});

it("ends a stream that goes silent past the idle window, and lets go of it", async () => {
    const cancel = jest.fn();
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(encoder.encode(`data: {"a":1}\n\n`)), cancel });
    expect(await collect(sseFrames(stream, 20))).toEqual([`data: {"a":1}`]);
    expect(cancel).toHaveBeenCalledTimes(1);
});

it("releases the stream reader and its idle timer when a read fails", async () => {
    jest.useFakeTimers();
    try {
        const stream = new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(new Error("connection lost")) });
        await expect(sseEvents(stream).next()).rejects.toThrow("connection lost");
        expect(jest.getTimerCount()).toBe(0);
        expect(stream.locked).toBe(false);
    } finally {
        jest.useRealTimers();
    }
});

it("reads a frame's data line as JSON, and nothing from a frame without one or with a malformed payload", () => {
    expect(sseData(`event: turn\ndata: {"kind":"end"}`)).toEqual({ kind: `end` });
    expect(sseData(`: keep-alive`)).toBeUndefined();
    expect(sseData(`data: {not json`)).toBeUndefined();
});

it("ends events at CRLF, CR and LF blank lines alike", () => {
    expect(parseSseText(`data: 1\r\n\r\ndata: 2\r\rdata: 3\n\n`).map((event) => event.data)).toEqual([`1`, `2`, `3`]);
});

it("joins every data line of an event with a newline", () => {
    expect(parseSseText(`data: {"a":\ndata: 1}\n\n`).map((event) => event.data)).toEqual([`{"a":\n1}`]);
    expect(sseData(`data: {"a":\ndata: 1}`)).toEqual({ a: 1 });
});

it("reads event, id and retry, keeps the last id across events, and skips comments", () => {
    const events = parseSseText(`: hello\nevent: turn\nid: 7\nretry: 3000\ndata: x\n\ndata: y\n\n`);
    expect(events.map(({ event, data, id, retry }) => ({ event, data, id, retry }))).toEqual([
        { event: `turn`, data: `x`, id: `7`, retry: 3000 },
        { event: undefined, data: `y`, id: `7`, retry: undefined },
    ]);
});

it("drops one space after the colon and no more, and a leading byte-order mark", () => {
    expect(parseSseText(`\uFEFFdata:  two spaces\n\n`).map((event) => event.data)).toEqual([` two spaces`]);
});

it("keeps each event's raw text, its blank line included, for a reader forwarding it unchanged", () => {
    expect(parseSseText(`event: a\r\ndata: 1\r\n\r\n: ping\n\n`).map((event) => event.raw)).toEqual([`event: a\r\ndata: 1\r\n\r\n`, `: ping\n\n`]);
});

it("preserves events and raw text at every chunk boundary, including a pending CR at EOF", () => {
    for (const text of [
        `\uFEFF: hello\r\nid: 7\revent: turn\ndata: first\r\ndata: second\r\n\r\ndata: last`,
        `data: first\r\rdata: second\r`,
        `data: first\r\n\r\n`,
        `\r\r\n\n`,
    ]) {
        const expected = parseSseText(text);
        const cuts = Array.from({ length: text.length + 1 }, (_, cut) => [text.slice(0, cut), ``, text.slice(cut)]);
        for (const pieces of [...cuts, text.split(``)]) {
            const events: SseEvent[] = [];
            const parser = createSseParser((event) => events.push(event));
            for (const piece of pieces) {
                parser.feed(piece);
            }
            parser.end();
            expect(events).toEqual(expected);
        }
        expect(expected.map((event) => event.raw).join(``)).toBe(text);
    }
});
