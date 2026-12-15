import { refusedByMux, StreamMux } from "./streamMux";
import { FakeMuxSocket } from "./streamMux.testing";

const utf8 = new TextEncoder();
const text = new TextDecoder();
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// A socket that opened, and the mux over it.
const opened = async (answer: ConstructorParameters<typeof FakeMuxSocket>[1] = () => `hold`) => {
    const socket = new FakeMuxSocket(`ws://daemon.test/system/mux`, answer);
    const mux = new StreamMux(socket);
    socket.accept();
    expect(await mux.ready).toBe(true);
    return { socket, mux };
};

const get = (path: string, signal: AbortSignal = new AbortController().signal) => ({ method: `GET` as const, path, headers: [], signal });

describe(`StreamMux`, () => {
    it(`answers a call with its own Response: status, headers and body, as the daemon framed them`, async () => {
        const { mux, socket } = await opened(() => Response.json({ entries: [`a`, `b`] }, { status: 203, headers: { "x-own": `1` } }));
        const response = await mux.carry({ ...get(`/workspace/children?path=src`), headers: [[`authorization`, `Bearer t`]] });
        expect(response.status).toBe(203);
        expect(response.headers.get(`x-own`)).toBe(`1`);
        expect(await response.json()).toEqual({ entries: [`a`, `b`] });
        expect(socket.sent[0]).toEqual({ op: `open`, id: 1, method: `GET`, path: `/workspace/children?path=src`, headers: [[`authorization`, `Bearer t`]] });
    });

    it(`hands a stream's frames to its reader as they arrive, and ends it with the daemon's end`, async () => {
        const { mux, socket } = await opened();
        const answer = mux.carry(get(`/events`));
        socket.say({ op: `head`, id: 1, status: 200, headers: [[`content-type`, `text/event-stream`]] });
        const reader = (await answer).body?.getReader();
        socket.frame(1, utf8.encode(`data: one\n\n`));
        expect(text.decode((await reader?.read())?.value)).toBe(`data: one\n\n`);
        socket.frame(1, utf8.encode(`data: two\n\n`));
        expect(text.decode((await reader?.read())?.value)).toBe(`data: two\n\n`);
        socket.say({ op: `end`, id: 1 });
        expect((await reader?.read())?.done).toBe(true);
    });

    it(`keeps each channel's frames to its own reader`, async () => {
        const { mux, socket } = await opened();
        const first = mux.carry(get(`/events`));
        const second = mux.carry(get(`/agent/attach`));
        socket.say({ op: `head`, id: 2, status: 200, headers: [] });
        socket.say({ op: `head`, id: 1, status: 200, headers: [] });
        socket.frame(2, utf8.encode(`two`));
        socket.frame(1, utf8.encode(`one`));
        socket.say({ op: `end`, id: 1 });
        socket.say({ op: `end`, id: 2 });
        expect(await (await first).text()).toBe(`one`);
        expect(await (await second).text()).toBe(`two`);
    });

    it(`rejects a call aborted before its head as fetch does, and tells the daemon`, async () => {
        const { mux, socket } = await opened();
        const stop = new AbortController();
        const answer = mux.carry(get(`/system/metrics`, stop.signal));
        stop.abort();
        await expect(answer).rejects.toMatchObject({ name: `AbortError` });
        expect(socket.cancelled).toEqual([1]);
    });

    it(`errors a body aborted mid-stream, and tells the daemon`, async () => {
        const { mux, socket } = await opened();
        const stop = new AbortController();
        const answer = mux.carry(get(`/events`, stop.signal));
        socket.say({ op: `head`, id: 1, status: 200, headers: [] });
        const reader = (await answer).body?.getReader();
        stop.abort();
        await expect(reader?.read()).rejects.toMatchObject({ name: `AbortError` });
        expect(socket.cancelled).toEqual([1]);
    });

    it(`tells the daemon when the reader lets a body go`, async () => {
        const { mux, socket } = await opened();
        const answer = mux.carry(get(`/events`));
        socket.say({ op: `head`, id: 1, status: 200, headers: [] });
        await (await answer).body?.cancel();
        expect(socket.cancelled).toEqual([1]);
    });

    it(`reads a dropped socket as a dropped connection: a call waiting rejects, a body being read errors`, async () => {
        const { mux, socket } = await opened();
        const streaming = mux.carry(get(`/events`));
        socket.say({ op: `head`, id: 1, status: 200, headers: [] });
        const reader = (await streaming).body?.getReader();
        const waiting = mux.carry(get(`/system/metrics`));
        const closed = new Promise<void>((resolve) => mux.onClosed(resolve));
        socket.drop();
        await expect(waiting).rejects.toBeInstanceOf(TypeError);
        await expect(reader?.read()).rejects.toBeInstanceOf(TypeError);
        await closed;
        expect(mux.state).toBe(`closed`);
        await expect(mux.carry(get(`/system/metrics`))).rejects.toBeInstanceOf(TypeError);
    });

    it(`ends a body the daemon could not finish with that error`, async () => {
        const { mux, socket } = await opened();
        const answer = mux.carry(get(`/events`));
        socket.say({ op: `head`, id: 1, status: 200, headers: [] });
        const body = (await answer).text();
        socket.say({ op: `end`, id: 1, error: `the handler threw` });
        await expect(body).rejects.toThrow(`the handler threw`);
    });

    it(`gives an answer that carries no body by its status none`, async () => {
        const { mux } = await opened(() => new Response(null, { status: 204 }));
        const response = await mux.carry({ method: `POST`, path: `/agents/a1/seen`, headers: [], body: `{}`, signal: new AbortController().signal });
        expect(response.status).toBe(204);
        expect(response.body).toBeNull();
    });

    it(`says it never opened when the socket closes first`, async () => {
        const socket = new FakeMuxSocket(`ws://daemon.test/system/mux`, () => `hold`);
        const mux = new StreamMux(socket);
        socket.drop();
        expect(await mux.ready).toBe(false);
        expect(mux.state).toBe(`closed`);
    });

    it(`ignores what is no message of this protocol, and a frame for a channel it does not hold`, async () => {
        const { mux, socket } = await opened(() => new Response(`ok`));
        socket.dispatchEvent(new MessageEvent(`message`, { data: `not json` }));
        socket.say({ op: `tick` });
        socket.frame(99, utf8.encode(`stray`));
        expect(await (await mux.carry(get(`/system/metrics`))).text()).toBe(`ok`);
        await settle();
        expect(mux.state).toBe(`open`);
    });

    it(`tells the daemon's refusal from an answer`, async () => {
        const { mux } = await opened(() => `refuse`);
        expect(refusedByMux(await mux.carry(get(`/health`)))).toBe(true);
        expect(refusedByMux(new Response(null, { status: 421 }))).toBe(false);
    });
});
