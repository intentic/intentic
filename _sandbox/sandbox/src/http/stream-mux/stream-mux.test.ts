import { MUX_FRAME_BYTES, MUX_MAX_CHANNELS, MUX_REFUSED_HEADER } from "@intentic/sandbox-contract/protocol/stream-mux";
import { servedFromHere } from "../../auth/browser-origins.js";
import { LAN_DOOR_HEADER, listenerIn, LOOPBACK_LISTENER } from "../../auth/proofs/listener.js";
import { muxHarness } from "./stream-mux.testing.js";

const utf8 = new TextEncoder();
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// A body that hands out chunks only as it is read, and says when it was cancelled, so a test sees what was pulled.
const counted = (chunks: readonly string[]) => {
    const state = { pulled: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
        pull: (controller) => {
            const next = chunks[state.pulled];
            state.pulled += 1;
            if (next === undefined) {
                controller.close();
                return;
            }
            controller.enqueue(utf8.encode(next));
        },
        cancel: () => {
            state.cancelled = true;
        },
    });
    return { state, body };
};

test("a channel answers its call's head, its body and its end, as the app answered it", async () => {
    const asked: Request[] = [];
    const mux = muxHarness(async (request) => {
        asked.push(request);
        return Response.json({ path: new URL(request.url).pathname, query: new URL(request.url).search }, { status: 201, headers: { "x-own": "kept" } });
    });
    const response = await mux.fetch(new Request("http://sandbox-test.local/workspace/children?path=src", { headers: { authorization: "Bearer t" } }));
    expect(response.status).toBe(201);
    expect(response.headers.get("x-own")).toBe("kept");
    expect(await response.json()).toEqual({ path: "/workspace/children", query: "?path=src" });
    expect(asked[0]?.headers.get("authorization")).toBe("Bearer t");
});

test("a POST's body reaches the app as sent", async () => {
    const mux = muxHarness(async (request) => Response.json({ got: await request.json(), method: request.method }));
    const response = await mux.fetch(
        new Request("http://sandbox-test.local/system/presence", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ clientId: "c1", idle: true }),
        }),
    );
    expect(await response.json()).toEqual({ got: { clientId: "c1", idle: true }, method: "POST" });
});

test("a call says nothing of how it reached the daemon: netd's word and the browser's come off the upgrade", async () => {
    const asked: Request[] = [];
    const mux = muxHarness(
        async (request) => {
            asked.push(request);
            return new Response(null, { status: 204 });
        },
        { upgradeHeaders: { "x-intentic-listener": "loopback", origin: "https://app.test", cookie: "session=upgrade" } },
    );
    await mux.fetch(
        new Request("http://sandbox-test.local/system/metrics", {
            headers: { "x-intentic-listener": "tunnel-lie", "x-intentic-preview": "pass", "accept-encoding": "gzip", "x-request-id": "r1" },
        }),
    );
    const headers = asked[0]?.headers;
    expect(headers?.get("x-intentic-listener")).toBe("loopback");
    expect(headers?.get("origin")).toBe("https://app.test");
    expect(headers?.get("x-intentic-preview")).toBeNull();
    expect(headers?.get("accept-encoding")).toBeNull();
    expect(headers?.get("cookie")).toBeNull();
    expect(headers?.get("x-request-id")).toBe("r1");
});

test("a call over a socket that came through the LAN door is no more local than the socket, whatever it says", async () => {
    const asked: Request[] = [];
    const mux = muxHarness(
        async (request) => {
            asked.push(request);
            return new Response(null, { status: 204 });
        },
        { upgradeHeaders: { "x-intentic-listener": LOOPBACK_LISTENER, [LAN_DOOR_HEADER]: "1" } },
    );
    await mux.fetch(new Request("http://sandbox-test.local/system/metrics", { headers: { [LAN_DOOR_HEADER]: "" } }));
    const headers = asked[0]?.headers;
    expect(headers?.get(LAN_DOOR_HEADER)).toBe("1");
    expect(headers && listenerIn(headers)).toBeUndefined();
});

test("a door, a bulk transfer, another stream or an unknown route is refused, for the caller to send over HTTP", async () => {
    let dispatched = 0;
    const mux = muxHarness(async () => {
        dispatched += 1;
        return new Response("no");
    });
    for (const [method, path] of [
        ["GET", "/health"],
        ["GET", "/workspace/download?path=a"],
        ["GET", "/ci/feed"],
        ["GET", "/no/such/route"],
        ["GET", "/system/mux"],
    ] as const) {
        const response = await mux.fetch(new Request(`http://sandbox-test.local${path}`, { method }));
        expect(response.status).toBe(421);
        expect(response.headers.get(MUX_REFUSED_HEADER)).toBe("refused");
    }
    expect(dispatched).toBe(0);
});

test("the two streams are carried, and a stream's body arrives as it is written", async () => {
    const { state, body } = counted(["data: one\n\n", "data: two\n\n"]);
    const mux = muxHarness(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const response = await mux.fetch(new Request("http://sandbox-test.local/events?clientId=c1"));
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(await response.text()).toBe("data: one\n\ndata: two\n\n");
    expect(state.pulled).toBe(3);
    const attach = muxHarness(async () => new Response("ok"));
    expect((await attach.fetch(new Request("http://sandbox-test.local/agent/attach", { method: "POST", body: "{}" }))).status).toBe(200);
});

test("a body longer than a frame leaves in frames of at most MUX_FRAME_BYTES, whole on arrival", async () => {
    const long = "x".repeat(MUX_FRAME_BYTES * 2 + 10);
    // One chunk, as a handler that answers a long JSON body at once hands it over.
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            controller.enqueue(utf8.encode(long));
            controller.close();
        },
    });
    const mux = muxHarness(async () => new Response(body));
    const response = await mux.fetch(new Request("http://sandbox-test.local/workspace/children"));
    expect(await response.text()).toBe(long);
    const frames = mux.sent.filter((frame): frame is Uint8Array => frame instanceof Uint8Array);
    expect(frames.map((frame) => frame.byteLength - 4)).toEqual([MUX_FRAME_BYTES, MUX_FRAME_BYTES, 10]);
});

test("a caller that stops listening cancels its call: the request's signal aborts and its body is let go", async () => {
    const { state, body } = counted(["data: one\n\n", "data: two\n\n", "data: three\n\n"]);
    let signal: AbortSignal | undefined;
    const mux = muxHarness(async (request) => {
        signal = request.signal;
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    const stop = new AbortController();
    const response = await mux.fetch(new Request("http://sandbox-test.local/events", { signal: stop.signal }));
    const reader = response.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: one\n\n");
    stop.abort();
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(state.cancelled).toBe(true);
});

test("a socket that closes cancels every call still open on it", async () => {
    const signals: AbortSignal[] = [];
    const mux = muxHarness(async (request) => {
        signals.push(request.signal);
        return new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) }));
    });
    await mux.fetch(new Request("http://sandbox-test.local/events"));
    await mux.fetch(new Request("http://sandbox-test.local/agent/attach", { method: "POST", body: "{}" }));
    mux.session.closed();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
});

test("a full socket stops every channel reading its answer until it drains", async () => {
    const { state, body } = counted(["a", "b", "c", "d"]);
    const mux = muxHarness(async () => new Response(body), { held: true, limits: { highWaterBytes: 100 } });
    // Over the mark before the first chunk is read: nothing is pulled past the one a stream reads to start.
    mux.buffered = 101;
    const response = await mux.fetch(new Request("http://sandbox-test.local/events"));
    await settle();
    const pulledWhileFull = state.pulled;
    expect(pulledWhileFull).toBeLessThanOrEqual(1);
    mux.drain();
    expect(await response.text()).toBe("abcd");
    expect(state.pulled).toBeGreaterThan(pulledWhileFull);
});

test("a socket full for longer than the stall allows is closed, and its calls cancelled", async () => {
    const { state, body } = counted(["a", "b"]);
    const mux = muxHarness(async () => new Response(body), { held: true, limits: { highWaterBytes: 100, stallMs: 20 } });
    mux.buffered = 101;
    await mux.fetch(new Request("http://sandbox-test.local/events"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(mux.closedWith?.code).toBe(1013);
    expect(state.cancelled).toBe(true);
});

test("past MUX_MAX_CHANNELS open at once, a call is refused rather than held", async () => {
    const mux = muxHarness(async () => new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) })));
    for (let index = 0; index < MUX_MAX_CHANNELS; index += 1) {
        expect((await mux.fetch(new Request("http://sandbox-test.local/events"))).status).toBe(200);
    }
    expect((await mux.fetch(new Request("http://sandbox-test.local/events"))).status).toBe(421);
});

test("a channel reopened under an id still open is a broken client, and closes the socket", async () => {
    const mux = muxHarness(async () => new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) })));
    const open = JSON.stringify({ op: "open", id: 7, method: "GET", path: "/events", headers: [] });
    mux.session.receive(open);
    await settle();
    mux.session.receive(open);
    expect(mux.closedWith?.code).toBe(1002);
});

test("an answer the app failed to finish ends its channel with an error, which the reader reads as a dropped connection", async () => {
    const mux = muxHarness(
        async () =>
            new Response(
                new ReadableStream<Uint8Array>({
                    start: (controller) => {
                        controller.enqueue(utf8.encode("data: one\n\n"));
                        controller.error(new Error("the handler threw"));
                    },
                }),
            ),
    );
    const response = await mux.fetch(new Request("http://sandbox-test.local/events"));
    await expect(response.text()).rejects.toThrow("the handler threw");
});

test("what is no message of this protocol is ignored", async () => {
    let dispatched = 0;
    const mux = muxHarness(async () => {
        dispatched += 1;
        return new Response("x");
    });
    mux.session.receive("not json");
    mux.session.receive(JSON.stringify({ op: "whatever", id: 1 }));
    await settle();
    expect(dispatched).toBe(0);
    expect(mux.closedWith).toBeUndefined();
});

// The editor's own copy opens its socket from the address that served it: the public address as configured, or a
// loopback literal on the loopback port it was opened on. Nothing else passes.
describe("servedFromHere", () => {
    const publicUrl = "https://sandbox-82789f4106b4.sbx.intentic.dev";
    const tunnel = { host: "sandbox-82789f4106b4.sbx.intentic.dev", listener: undefined, publicUrl };
    const loopback = { host: "127.0.0.1:30238", listener: LOOPBACK_LISTENER, publicUrl };

    it("admits the sandbox's public address", () => {
        expect(servedFromHere("https://sandbox-82789f4106b4.sbx.intentic.dev", tunnel)).toBe(true);
        expect(servedFromHere("https://sandbox-000000000000.sbx.intentic.dev", tunnel)).toBe(false);
        expect(servedFromHere("https://sandbox-82789f4106b4.sbx.intentic.dev", { ...tunnel, publicUrl: "" })).toBe(false);
    });

    it("admits a loopback literal only on the loopback port, and only for the host the request came to", () => {
        expect(servedFromHere("http://127.0.0.1:30238", loopback)).toBe(true);
        expect(servedFromHere("http://127.0.0.1:30239", loopback)).toBe(false);
        expect(servedFromHere("http://127.0.0.1:30238", { ...loopback, listener: undefined })).toBe(false);
    });

    it("never admits a name that only resolves to loopback, or what is no origin at all", () => {
        expect(servedFromHere("http://rebound.example:30238", { ...loopback, host: "rebound.example:30238" })).toBe(false);
        expect(servedFromHere("null", loopback)).toBe(false);
    });
});

test("a socket whose calls keep being refused for want of a sign-in is closed, and one that is signed in never is", async () => {
    let refusals = 3;
    const mayBeRefused = (): boolean => {
        refusals -= 1;
        return refusals >= 0;
    };
    const ask = new Request("http://sandbox-test.local/workspace/children");
    const signedIn = muxHarness(async () => new Response("ok"), { mayBeRefused });
    for (let call = 0; call < 20; call += 1) {
        await signedIn.fetch(ask);
    }
    expect(signedIn.closedWith).toBeUndefined();
    const stranger = muxHarness(async () => new Response("no", { status: 401 }), { mayBeRefused });
    for (let call = 0; call < 3; call += 1) {
        expect((await stranger.fetch(ask)).status).toBe(401);
    }
    expect(stranger.closedWith).toBeUndefined();
    void stranger.fetch(ask).catch(() => undefined);
    await settle();
    expect(stranger.closedWith?.code).toBe(1013);
});
