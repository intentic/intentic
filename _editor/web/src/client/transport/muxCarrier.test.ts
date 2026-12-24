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
});
