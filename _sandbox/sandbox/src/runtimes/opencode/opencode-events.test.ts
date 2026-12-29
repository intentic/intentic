import { WORKSPACE_ROOT } from "@intentic/constants";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import { type OpenCodeEvents, type OpenCodeListener, openEventStream } from "./opencode-events.js";
import type { OpenCodeForm } from "./opencode-forms.js";
import { eventSubscription } from "./testing/opencode-events.testing.js";

// The server's one event stream, read once and fanned out. The server is a fake whose `event.subscribe` is a stream
// this test feeds by hand: what it sends, when it ends, and how it fails.

const CONNECTED: OpenCodeEvent = { id: "evt_connected", type: "server.connected", data: {} };
// Two events as OpenCode 2.0.26 publishes them; which kind does not matter to the fan-out, only that they pass whole.
const IDLE: OpenCodeEvent = { id: "evt_idle", created: 1_791_493_690_000, type: "session.idle", data: { sessionID: "ses_1" } };
const ASKED: OpenCodeEvent = {
    id: "evt_asked",
    created: 1_791_493_690_080,
    type: "permission.asked",
    location: { directory: WORKSPACE_ROOT },
    data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["git push origin main"], save: ["git push *"] },
};

type Sent = { readonly event: OpenCodeEvent } | { readonly error: unknown } | { readonly end: true };

const fakeServer = () => {
    const queue: Sent[] = [];
    let wake = Promise.withResolvers<void>();
    // Every subscription's signal, so a test can see the stream being let go.
    const signals: (AbortSignal | undefined)[] = [];
    const deliver = (sent: Sent): void => {
        queue.push(sent);
        wake.resolve();
    };
    async function* stream(signal: AbortSignal | undefined): AsyncGenerator<OpenCodeEvent> {
        for (;;) {
            const next = queue.shift();
            if (next === undefined) {
                // Ends once its subscriber aborts, as the real client's stream does.
                if (signal?.aborted === true) {
                    return;
                }
                const aborted = Promise.withResolvers<void>();
                signal?.addEventListener("abort", () => aborted.resolve(), { once: true });
                await Promise.race([wake.promise, aborted.promise]);
                wake = Promise.withResolvers<void>();
                continue;
            }
            if ("end" in next) {
                return;
            }
            if ("error" in next) {
                throw next.error;
            }
            yield next.event;
        }
    }
    const subscribe = eventSubscription((options) => {
        signals.push(options?.signal);
        return stream(options?.signal);
    });
    return {
        client: unstubbed<OpenCodeClient>("client", { event: unstubbed<OpenCodeClient["event"]>("event", { subscribe }) }),
        signals,
        send: (event: OpenCodeEvent) => deliver({ event }),
        end: () => deliver({ end: true }),
        fail: (error: unknown) => deliver({ error }),
    };
};

// What one listener heard, in order.
const recorder = () => {
    const events: OpenCodeEvent[] = [];
    const lost: Error[] = [];
    const listener: OpenCodeListener = { event: (event) => void events.push(event), lost: (reason) => void lost.push(reason) };
    return { listener, events, lost };
};

// How the open came out, once it has.
interface Opened {
    value?: OpenCodeEvents;
    error?: Error;
}

// Opens the stream against a fake server with `onEvent`, `ended` and `onUnclaimedForm` recorded; `opened` settles with the open.
const opening = () => {
    const server = fakeServer();
    const seen: OpenCodeEvent[] = [];
    const ended: Error[] = [];
    const settled: Opened = {};
    const unclaimed: { readonly id: string; readonly directory: string | undefined }[] = [];
    const opened = openEventStream(server.client, {
        onEvent: (event) => void seen.push(event),
        ended: (reason) => void ended.push(reason),
        onUnclaimedForm: ({ id }, directory) => void unclaimed.push({ id, directory }),
    }).then(
        (events) => {
            settled.value = events;
            return events;
        },
        (error: Error) => {
            settled.error = error;
            throw error;
        },
    );
    return { server, seen, ended, unclaimed, settled, opened };
};

// Lets the fake stream and the reader drain every queued step: a macrotask turn runs after all their microtasks.
const drain = realYield;

const opens: OpenCodeEvents[] = [];
afterEach(() => {
    for (const events of opens.splice(0)) {
        events.close();
    }
    jest.useRealTimers();
});

const connected = async () => {
    const open = opening();
    open.server.send(CONNECTED);
    const events = await open.opened;
    opens.push(events);
    return { ...open, events };
};

test("the stream is handed over once the server confirms it, and the confirmation itself goes to nobody", async () => {
    const { server, seen, ended, settled, opened } = opening();
    await drain();
    expect(settled).toEqual({});
    expect(server.signals.map((signal) => signal?.aborted)).toEqual([false]);

    server.send(CONNECTED);
    const events = await opened;
    opens.push(events);
    const heard = recorder();
    events.listen(heard.listener);
    await drain();

    expect(seen).toEqual([]);
    expect(heard.events).toEqual([]);
    expect(ended).toEqual([]);
});

test("every event reaches onEvent and each listener in order, and one that stops listening hears nothing more", async () => {
    const { server, seen, events } = await connected();
    const leaving = recorder();
    const staying = recorder();
    const stop = events.listen(leaving.listener);
    events.listen(staying.listener);
    server.send(ASKED);
    await drain();

    stop();
    server.send(IDLE);
    await drain();

    expect(seen).toEqual([ASKED, IDLE]);
    expect(leaving.events).toEqual([ASKED]);
    expect(staying.events).toEqual([ASKED, IDLE]);
    expect(leaving.lost).toEqual([]);
});

// An MCP server's form names no session, so nobody can tell from the event alone that it is not theirs: it is handed to
// one listener or to the service, never to them all.
test("an app's form reaches the newest listener that takes it and no other, and one nobody takes is the service's", async () => {
    const { server, unclaimed, events } = await connected();
    const raisedBy = (app: string): OpenCodeEvent => ({
        id: `evt_${app}`,
        created: 1_791_493_690_100,
        type: "form.created",
        location: { directory: WORKSPACE_ROOT },
        data: {
            form: { id: `frm_${app}`, sessionID: "global", title: "asks", metadata: { server: app }, fields: [{ key: "sure", type: "boolean" }] },
        },
    });
    const takes =
        (app: string) =>
        (form: OpenCodeForm): boolean =>
            form.metadata?.["server"] === app;
    const older = recorder();
    const newer = recorder();
    const other = recorder();
    const plain = recorder();
    events.listen({ ...older.listener, takes: takes("mine") });
    events.listen({ ...newer.listener, takes: takes("mine") });
    events.listen({ ...other.listener, takes: takes("theirs") });
    events.listen(plain.listener);

    server.send(raisedBy("mine"));
    server.send(raisedBy("nobodys"));
    await drain();

    expect(newer.events).toEqual([raisedBy("mine")]);
    expect([...older.events, ...other.events, ...plain.events]).toEqual([]);
    expect(unclaimed).toEqual([{ id: "frm_nobodys", directory: WORKSPACE_ROOT }]);
});

// A turn waiting on its session's end would wait for ever on a stream that is gone; the service boots afresh on `ended`.
test("a stream that fails tells every listener why, the service once, and whoever listens later at once", async () => {
    const { server, ended, events } = await connected();
    const first = recorder();
    const second = recorder();
    events.listen(first.listener);
    events.listen(second.listener);
    const failure = new Error("socket hang up");

    server.fail(failure);
    await drain();
    const late = recorder();
    events.listen(late.listener);

    expect(first.lost).toEqual([failure]);
    expect(second.lost).toEqual([failure]);
    expect(late.lost).toEqual([new Error("OpenCode's event stream ended.")]);
    expect(ended).toEqual([failure]);
    expect(server.signals.map((signal) => signal?.aborted)).toEqual([true]);
});

test("a server that never confirms its stream is given up on after 15 seconds, and the subscription let go", async () => {
    jest.useFakeTimers();
    const { server, ended, settled, opened } = opening();
    const outcome = opened.then(
        () => "opened",
        (error: Error) => error.message,
    );

    await advanceTimersByTimeAsync(14_999);
    expect(settled).toEqual({});
    expect(ended).toEqual([]);

    await advanceTimersByTimeAsync(1);
    expect(await outcome).toBe("OpenCode's event stream did not connect.");
    // The open's own rejection is the answer; `ended` is for a stream that was open.
    expect(ended).toEqual([]);
    expect(server.signals.map((signal) => signal?.aborted)).toEqual([true]);
});

// It once waited out the whole 15 s and then threw "did not connect", dropping the stream's own reason (a refused
// connection, a 401), and fired `ended` meanwhile, so the service forgot the boot it was still in the middle of and an
// acquisition in that window booted a second server.
test("a stream that fails before the server confirms it fails the open at once, with its own error, and ends nothing", async () => {
    jest.useFakeTimers();
    const { server, ended, settled, opened } = opening();
    opened.catch(() => {});
    const refused = new Error("connect ECONNREFUSED 127.0.0.1:4096");

    server.fail(refused);
    await drain();

    expect(settled.error).toBe(refused);
    expect(ended).toEqual([]);
});

test("close lets the stream go quietly: nobody is told it was lost, and the service is not told it ended", async () => {
    const { server, ended, events } = await connected();
    const heard = recorder();
    events.listen(heard.listener);

    events.close();
    server.send(IDLE);
    await drain();

    expect(server.signals.map((signal) => signal?.aborted)).toEqual([true]);
    expect(heard.events).toEqual([]);
    expect(heard.lost).toEqual([]);
    expect(ended).toEqual([]);
});

describe("a stream that drops while its server runs", () => {
    // Opened as the service opens it: told whether the server still runs, and told when the stream came back.
    const reopening = async (alive: () => boolean) => {
        const server = fakeServer();
        const ended: Error[] = [];
        let resumes = 0;
        const opened = openEventStream(server.client, {
            ended: (reason) => void ended.push(reason),
            alive,
            onResume: () => {
                resumes += 1;
            },
        });
        server.send(CONNECTED);
        const events = await opened;
        opens.push(events);
        return { server, ended, events, resumes: () => resumes };
    };

    test("is opened again, and every listener told it resumed once the server confirms it, then hears what follows", async () => {
        jest.useFakeTimers();
        const { server, ended, events, resumes } = await reopening(() => true);
        const heard = recorder();
        let resumed = 0;
        events.listen({ ...heard.listener, resumed: () => void (resumed += 1) });

        server.end();
        await advanceTimersByTimeAsync(250);
        expect(server.signals).toHaveLength(2);
        server.send(CONNECTED);
        server.send(IDLE);
        await drain();

        expect(resumed).toBe(1);
        expect(resumes()).toBe(1);
        expect(heard.events).toEqual([IDLE]);
        expect(heard.lost).toEqual([]);
        expect(ended).toEqual([]);
    });

    // A server that exited cannot answer a new stream: the drop is its going away, said at once as before.
    test("is lost at once when the server no longer runs", async () => {
        const { server, ended, events } = await reopening(() => false);
        const heard = recorder();
        events.listen(heard.listener);

        server.end();
        await drain();

        expect(heard.lost).toEqual([new Error("OpenCode's event stream ended.")]);
        expect(ended).toHaveLength(1);
        expect(server.signals).toHaveLength(1);
    });

    test("is given up on after three tries that never connect, with the last try's own reason", async () => {
        jest.useFakeTimers();
        const { server, ended, events } = await reopening(() => true);
        const heard = recorder();
        events.listen(heard.listener);

        server.end();
        for (const backoff of [250, 500, 750]) {
            await advanceTimersByTimeAsync(backoff);
            server.fail(new Error("connect ECONNREFUSED"));
            await drain();
        }

        expect(server.signals).toHaveLength(4);
        expect(heard.lost).toEqual([new Error("connect ECONNREFUSED")]);
        expect(ended).toHaveLength(1);
    });
});
