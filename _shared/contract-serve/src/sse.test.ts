import { eventStream, type StreamSink } from "./sse.js";

afterEach(() => {
    jest.useRealTimers();
});

const opened = () => {
    let sink: StreamSink<unknown> | undefined;
    const request = new AbortController();
    const answer = eventStream(new Request(`http://localhost/agent/attach`, { signal: request.signal }), (given) => {
        sink = given;
        return () => {};
    });
    const reader = answer.body!.getReader();
    const next = async (): Promise<string | undefined> => {
        const { value } = await reader.read();
        return value === undefined ? undefined : new TextDecoder().decode(value);
    };
    return { sink: sink!, next, drop: () => request.abort() };
};

describe(`eventStream`, () => {
    it(`follows a message, or a burst, with comments ever further apart, so WebKitGTK hands the page all of it`, async () => {
        jest.useFakeTimers();
        const { sink, next } = opened();
        sink.emit(1);
        sink.emit(2);
        expect(await next()).toBe(`event: message\ndata: 1\n\n`);
        expect(await next()).toBe(`event: message\ndata: 2\n\n`);
        for (const ms of [10, 40, 160, 640, 2_560, 5_000, 5_000]) {
            jest.advanceTimersByTime(ms - 1);
            const comment = next();
            jest.advanceTimersByTime(1);
            expect(await comment).toBe(`:\n\n`);
        }
        sink.close();
        expect(await next()).toBe(`event: done\n\n`);
        expect(await next()).toBeUndefined();
    });

    it(`says a quiet stream is still there every five seconds, until it ends`, async () => {
        jest.useFakeTimers();
        const { next, drop } = opened();
        jest.advanceTimersByTime(5_000);
        expect(await next()).toBe(`:\n\n`);
        jest.advanceTimersByTime(5_000);
        expect(await next()).toBe(`:\n\n`);
        drop();
        expect(jest.getTimerCount()).toBe(0);
        expect(await next()).toBeUndefined();
    });

    // A teardown never run is a subscription nobody lets go of, for as long as the app lives.
    it.each([
        [`the producer closes before it returns its teardown`, (sink: StreamSink<unknown>, _request: AbortController) => sink.close()],
        [`the asker had gone before the stream began`, (_sink: StreamSink<unknown>, request: AbortController) => request.abort()],
    ])(`tears down exactly once when %s`, async (_when, happens) => {
        const request = new AbortController();
        const teardown = jest.fn();
        const answer = eventStream(new Request(`http://localhost/events`, { signal: request.signal }), (sink) => {
            happens(sink, request);
            return teardown;
        });
        await answer.text();
        request.abort();
        expect(teardown).toHaveBeenCalledTimes(1);
    });
});
