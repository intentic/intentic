import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ref } from "vue";
import { acquireStreamSlot, resetStreamBudget, setStreamCapacity, setStreamCarrier } from "../../lib/streamBudget";
import { carriedFetch, carriesStreams, driveStreamMux, muxSettled, resetStreamMux, takeCarriedCount } from "./muxCarrier";
import { type FakeAnswer, FakeMuxSocket } from "./streamMux.testing";

const BASE = `http://127.0.0.1:7443`;
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// Every socket the window dialled, newest last, each answering as `answer` says.
const sockets: FakeMuxSocket[] = [];
let answer: (request: Request) => FakeAnswer | Promise<FakeAnswer> = (request) => Response.json({ carried: new URL(request.url).pathname });
// What went over HTTP instead.
const overHttp: Request[] = [];
const originalFetch = globalThis.fetch;
const aimedAt = ref<string | undefined>(undefined);
let stopDriving: () => void = () => undefined;

beforeEach(() => {
    sockets.length = 0;
    overHttp.length = 0;
    answer = (request) => Response.json({ carried: new URL(request.url).pathname });
    globalThis.fetch = Object.assign(
        async (input: RequestInfo | URL) => {
            const request = input instanceof Request ? input : new Request(input);
            overHttp.push(request);
            return Response.json({ http: new URL(request.url).pathname });
        },
        { preconnect: () => undefined },
    );
    aimedAt.value = undefined;
    stopDriving = driveStreamMux(
        () => aimedAt.value,
        (url) => {
            const socket = new FakeMuxSocket(url, (request) => answer(request));
            sockets.push(socket);
            return socket;
        },
    );
    takeCarriedCount();
});

afterEach(() => {
    stopDriving();
    resetStreamMux();
    resetStreamBudget();
    globalThis.fetch = originalFetch;
});

// The window aimed at BASE over HTTP/1.1, its socket open.
const openSocket = async (): Promise<FakeMuxSocket> => {
    aimedAt.value = BASE;
    const socket = sockets.at(-1);
    if (socket === undefined) {
        throw new Error(`no socket was dialled`);
    }
    socket.accept();
    await settle();
    return socket;
};

const get = (path: string, init?: RequestInit): Request => new Request(`${BASE}${path}`, init);

describe(`the window's socket`, () => {
    it(`is dialled at the daemon's own address, ws: beside http: and wss: beside https:, and only while one is wanted`, () => {
        expect(sockets).toHaveLength(0);
        aimedAt.value = BASE;
        expect(sockets.map((socket) => socket.url)).toEqual([`ws://127.0.0.1:7443/system/mux`]);
        aimedAt.value = `https://sandbox-1.loopback.test:7444`;
        expect(sockets.map((socket) => socket.url)).toEqual([`ws://127.0.0.1:7443/system/mux`, `wss://sandbox-1.loopback.test:7444/system/mux`]);
        expect(sockets[0]?.readyState).toBe(3);
        aimedAt.value = undefined;
        expect(sockets[1]?.readyState).toBe(3);
    });

    it(`carries the streams only once it is open, and not after it drops`, async () => {
        aimedAt.value = BASE;
        expect(carriesStreams(BASE)).toBe(false);
        const socket = await openSocket();
        expect(carriesStreams(BASE)).toBe(true);
        expect(carriesStreams(`http://127.0.0.1:9999`)).toBe(false);
        socket.drop();
        expect(carriesStreams(BASE)).toBe(false);
    });

    it(`is dialled again soon after one that had opened drops`, async () => {
        const first = await openSocket();
        jest.useFakeTimers();
        try {
            first.drop();
            expect(sockets).toHaveLength(1);
            await advanceTimersByTimeAsync(250);
            expect(sockets).toHaveLength(2);
        } finally {
            jest.useRealTimers();
        }
    });
});

describe(`carriedFetch`, () => {
    it(`is fetch itself where the window holds no socket`, async () => {
        const response = await carriedFetch(get(`/system/metrics`));
        expect(await response.json()).toEqual({ http: `/system/metrics` });
        expect(overHttp).toHaveLength(1);
    });

    it(`carries a call on the open socket, headers and body as sent, and counts it`, async () => {
        const seen: Request[] = [];
        answer = async (request) => {
            seen.push(request);
            return Response.json({ got: await request.json() });
        };
        const socket = await openSocket();
        const response = await carriedFetch(
            get(`/system/presence`, { method: `POST`, headers: { "content-type": `application/json`, authorization: `Bearer t` }, body: `{"idle":true}` }),
        );
        expect(await response.json()).toEqual({ got: { idle: true } });
        expect(overHttp).toHaveLength(0);
        expect(seen[0]?.headers.get(`authorization`)).toBe(`Bearer t`);
        expect(socket.sent).toHaveLength(1);
        expect(takeCarriedCount()).toBe(1);
        expect(takeCarriedCount()).toBe(0);
    });

    it(`gives every caller its own answer and its own error`, async () => {
        answer = (request) =>
            new URL(request.url).pathname === `/agents/a2/transcript` ? Response.json({ error: `no such agent` }, { status: 404 }) : Response.json({ rows: [] });
        await openSocket();
        const [found, missing] = await Promise.all([carriedFetch(get(`/agents/a1/transcript`)), carriedFetch(get(`/agents/a2/transcript`))]);
        expect([found.status, await found.json()]).toEqual([200, { rows: [] }]);
        expect([missing.status, await missing.json()]).toEqual([404, { error: `no such agent` }]);
    });

    it(`sends a call the daemon declines over HTTP, and that route's next call straight there`, async () => {
        answer = () => `refuse`;
        const socket = await openSocket();
        expect(await (await carriedFetch(get(`/workspace/download?path=a`))).json()).toEqual({ http: `/workspace/download` });
        expect(await (await carriedFetch(get(`/workspace/download?path=b`))).json()).toEqual({ http: `/workspace/download` });
        expect(socket.sent).toHaveLength(1);
        expect(overHttp).toHaveLength(2);
        expect(takeCarriedCount()).toBe(0);
    });

    it(`never carries an upload, a body it cannot read as text, or a call to another address`, async () => {
        const socket = await openSocket();
        await carriedFetch(get(`/workspace/upload?path=a`, { method: `POST`, headers: { "content-type": `application/octet-stream` }, body: new Uint8Array([1]) }));
        await carriedFetch(get(`/workspace/upload`, { method: `POST`, body: new FormData() }));
        await carriedFetch(new Request(`https://sandbox-1.edge.test/system/metrics`));
        await carriedFetch(get(`/system/presence`, { method: `POST`, headers: { "content-type": `application/json` }, body: `x`.repeat(300 * 1024) }));
        expect(socket.sent).toHaveLength(0);
        expect(overHttp).toHaveLength(4);
    });

    it(`waits a moment for a socket being dialled, then carries the call on it`, async () => {
        aimedAt.value = BASE;
        const answered = carriedFetch(get(`/workspace/children?path=src`));
        await settle();
        sockets[0]?.accept();
        expect(await (await answered).json()).toEqual({ carried: `/workspace/children` });
        expect(overHttp).toHaveLength(0);
    });

    it(`falls back to HTTP when the daemon has no socket: the upgrade fails, and every call goes over HTTP`, async () => {
        aimedAt.value = BASE;
        const answered = carriedFetch(get(`/workspace/children`));
        // An older daemon answers the upgrade 404, which a browser reports as a socket that closed before it opened.
        sockets[0]?.drop();
        expect(await (await answered).json()).toEqual({ http: `/workspace/children` });
        expect(await (await carriedFetch(get(`/system/metrics`))).json()).toEqual({ http: `/system/metrics` });
        expect(carriesStreams(BASE)).toBe(false);
    });

    it(`reads a socket that drops under a call as a dropped connection`, async () => {
        answer = () => `hold`;
        const socket = await openSocket();
        const answered = carriedFetch(get(`/events`));
        await settle();
        socket.drop();
        await expect(answered).rejects.toBeInstanceOf(TypeError);
    });
});

describe(`streams where the window holds a socket`, () => {
    const rationedUnlessCarried = (): void => setStreamCapacity(() => (carriesStreams(aimedAt.value) ? Number.POSITIVE_INFINITY : 2));

    it(`wait a moment for a socket being dialled and take no permit once it opens`, async () => {
        rationedUnlessCarried();
        setStreamCarrier((signal) => muxSettled(aimedAt.value, signal));
        aimedAt.value = BASE;
        const slot = acquireStreamSlot(`events`);
        await settle();
        sockets[0]?.accept();
        expect(await slot).toEqual(expect.any(Function));
        // Two more streams, which a pool of two would make wait: none does.
        await Promise.all([acquireStreamSlot(`attach`), acquireStreamSlot(`attach`), acquireStreamSlot(`attach`)]);
    });

    it(`are rationed as before where the daemon has no socket`, async () => {
        rationedUnlessCarried();
        setStreamCarrier((signal) => muxSettled(aimedAt.value, signal));
        aimedAt.value = BASE;
        const slot = acquireStreamSlot(`events`);
        sockets[0]?.drop();
        expect(await slot).toEqual(expect.any(Function));
        expect(muxSettled(BASE)).toBeUndefined();
    });
});

/* BEFORE AND AFTER, ON HTTP/1.1. A minute of one window's calls in the editor's own mix: every route its `perf.requests`
   reports named, summed over 980 reports (2026-11-29 to 2026-12-15, /history/logs/client.jsonl*: 265,888 calls), scaled
   to the 525 a minute a busy window made, rounded by largest remainder; ids, agents and devices folded together. Of those
   routes the daemon declines only what it has no route for (the two below) and /workspace/raw, a transfer, under one call
   a minute. Plus the window's streams: its /events and one attach per agent it follows. */
const MINUTE_OF_CALLS: readonly (readonly [string, string, number])[] = [
    [`GET`, `/workspace/children?path=src`, 146],
    [`GET`, `/system/metrics`, 94],
    [`GET`, `/runs/active`, 75],
    [`GET`, `/workspace/file?path=README.md`, 31],
    [`GET`, `/system/subagents`, 25],
    [`GET`, `/system/devices`, 15],
    [`POST`, `/system/presence`, 12],
    [`GET`, `/system/browsers`, 10],
    [`POST`, `/system/devices/abc-defg/commands/dev-rebuild-log`, 10],
    [`GET`, `/system/terminals`, 10],
    [`GET`, `/x/intentic-deployments/device/abc-defg/overview`, 10],
    [`GET`, `/agents/abc-defg/transcript`, 9],
    [`POST`, `/agents/abc-defg/draft`, 9],
    [`GET`, `/system/sync`, 8],
    [`POST`, `/x/intentic.pipelines/jobs`, 7],
    [`GET`, `/capabilities`, 7],
    [`GET`, `/agents/abc-defg/intentic/file-diff`, 6],
    [`GET`, `/agents/abc-defg/diff`, 6],
    [`GET`, `/agents`, 5],
    [`GET`, `/git/changes`, 4],
    [`POST`, `/extensions/usage`, 4],
    [`GET`, `/x/intentic.product-health/snapshot`, 3],
    [`GET`, `/workspace/thumb?path=a.png`, 3],
    [`GET`, `/x/intentic-deployments/komodo/abc-defg/overview`, 3],
    [`GET`, `/x/intentic.pipelines/runs`, 2],
    [`GET`, `/offload/fleet`, 2],
    [`POST`, `/x/intentic-maintenance/ledger`, 1],
    [`GET`, `/git/intentic/file-diff`, 1],
    [`GET`, `/git/remote-repos`, 1],
    [`GET`, `/agents/drafts`, 1],
    [`GET`, `/agents/abc-defg/root/file-diff`, 1],
    [`POST`, `/agent/attach`, 1],
    [`GET`, `/system/devices/abc-defg/remote`, 1],
    [`GET`, `/abc-defg/threads`, 1],
    [`GET`, `/abc-defg/tasks`, 1],
];
const DECLINED = new Set([`/abc-defg/threads`, `/abc-defg/tasks`]);
const STREAMS: readonly (readonly [string, string])[] = [
    [`GET`, `/events`],
    [`POST`, `/agent/attach`],
    [`POST`, `/agent/attach`],
    [`POST`, `/agent/attach`],
];

describe(`a minute of a window's calls`, () => {
    const replay = async (): Promise<{ readonly http: number; readonly carried: number }> => {
        const calls = MINUTE_OF_CALLS.flatMap(([method, path, count]) => Array.from({ length: count }, () => [method, path] as const));
        for (const [method, path] of [...STREAMS, ...calls]) {
            const init: RequestInit = method === `GET` ? {} : { method, headers: { "content-type": `application/json` }, body: `{}` };
            await (await carriedFetch(get(path, init))).arrayBuffer();
        }
        return { http: overHttp.length, carried: takeCarriedCount() };
    };

    it(`goes over HTTP whole without the socket, and rides it but for what the daemon declines with one`, async () => {
        answer = (request) => (DECLINED.has(new URL(request.url).pathname) ? `refuse` : new Response(`{}`));
        expect(MINUTE_OF_CALLS.reduce((sum, [, , count]) => sum + count, 0)).toBe(525);
        const before = await replay();
        expect(before).toEqual({ http: 529, carried: 0 });
        overHttp.length = 0;
        const socket = await openSocket();
        const after = await replay();
        // The streams and 523 of the 525 calls ride the socket; each declined route asks once and goes over HTTP.
        expect(after).toEqual({ http: 2, carried: 527 });
        expect(socket.sent).toHaveLength(529);
    });
});
