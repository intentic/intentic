import { createServer as createHttp1Server, type Server } from "node:http";
import http2, { type Http2Server, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { waitFor } from "@intentic/testing/bun";
import { opt } from "../opt.js";
import { h2Pool } from "./h2-pool.js";

// The kept HTTP/2 connections every request to a contact goes over: one connection carries every request to a host and
// is answered as fetch answers, one that ended is replaced, and whatever cannot go over one goes by the plain fetch. The
// servers here speak HTTP/2 in the clear, so the pool is told to keep http:// URLs too.

type Answer = (stream: ServerHttp2Stream, headers: http2.IncomingHttpHeaders, body: string) => void;

interface Far {
    readonly origin: string;
    readonly server: Http2Server;
    // Connections the server took, and the requests it read.
    sessions: number;
    // Ends every connection it holds, as an edge restarting or done holding one does: a GOAWAY, then the socket.
    readonly drop: () => void;
    readonly seen: { readonly path: string; readonly method: string; readonly type: string; readonly body: string }[];
}

const servers: { close: () => void }[] = [];

const isPort = (address: AddressInfo | string | null): address is AddressInfo => address !== null && typeof address !== "string";

// The loopback origin a test server listens on.
const originOf = (server: Server | Http2Server): string => {
    const address = server.address();
    if (!isPort(address)) {
        throw new Error("the test server listens on no port");
    }
    return `http://127.0.0.1:${address.port}`;
};
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

const echo: Answer = (stream, _headers, body) => {
    stream.respond({ ":status": 202, "content-type": "application/json", "retry-after": "5" });
    stream.end(JSON.stringify({ ok: true, got: body }));
};

const far = async (answer: Answer = echo): Promise<Far> => {
    const server = http2.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const held: http2.ServerHttp2Session[] = [];
    const state: Far = { origin: originOf(server), server, sessions: 0, seen: [], drop: () => held.splice(0).forEach((session) => session.close()) };
    server.on("session", (session) => {
        state.sessions += 1;
        held.push(session);
    });
    server.on("stream", (stream: ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
        let body = "";
        stream.on("data", (chunk: Buffer) => {
            body += chunk.toString();
        });
        stream.on("end", () => {
            state.seen.push({ path: String(headers[":path"]), method: String(headers[":method"]), type: String(headers["content-type"]), body });
            answer(stream, headers, body);
        });
    });
    return state;
};

const unexpected = async (): Promise<Response> => {
    throw new Error("went by the plain fetch");
};

const post = (url: string, body: string, signal?: AbortSignal): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    redirect: "error",
    ...opt("signal", signal),
});

test("every request to a host goes over one connection, answered as fetch answers", async () => {
    const host = await far();
    const pool = h2Pool(unexpected, { kept: () => true });
    const first = await pool.fetch(`${host.origin}/s2s/inbox?wake=x`, post("", `{"id":1}`));
    const second = await pool.fetch(`${host.origin}/s2s/inbox`, post("", `{"id":2}`));
    expect([first.status, first.headers.get("retry-after"), await first.json()]).toEqual([202, "5", { ok: true, got: `{"id":1}` }]);
    expect(await second.json()).toEqual({ ok: true, got: `{"id":2}` });
    expect(host.seen).toEqual([
        { path: "/s2s/inbox?wake=x", method: "POST", type: "application/json", body: `{"id":1}` },
        { path: "/s2s/inbox", method: "POST", type: "application/json", body: `{"id":2}` },
    ]);
    expect(host.sessions).toBe(1);
    expect(pool.size()).toBe(1);
    pool.close();
});

test("a warmed host's first request pays no connection of its own", async () => {
    const host = await far();
    const pool = h2Pool(unexpected, { kept: () => true });
    pool.warm(`${host.origin}/s2s/inbox`);
    pool.warm(`${host.origin}/s2s/identity`);
    expect((await pool.fetch(`${host.origin}/s2s/identity`, { redirect: "error" })).status).toBe(202);
    expect(host.sessions).toBe(1);
    pool.close();
});

test("a connection the far side ended is replaced, and what goes next is delivered", async () => {
    const host = await far();
    const pool = h2Pool(unexpected, { kept: () => true });
    await (await pool.fetch(`${host.origin}/a`, post("", "1"))).text();
    host.drop();
    await waitFor(() => expect(pool.size()).toBe(0));
    expect(await (await pool.fetch(`${host.origin}/b`, post("", "2"))).json()).toEqual({ ok: true, got: "2" });
    expect(host.sessions).toBe(2);
    pool.close();
});

test("a redirect is refused as fetch refuses it, and a missing answer ends at the caller's deadline", async () => {
    const host = await far((stream, headers) => {
        if (headers[":path"] === "/moved") {
            stream.respond({ ":status": 307, location: "https://elsewhere.example/" });
            stream.end();
        }
        // Anything else is never answered.
    });
    const pool = h2Pool(unexpected, { kept: () => true });
    await expect(pool.fetch(`${host.origin}/moved`, post("", "{}"))).rejects.toThrow(TypeError);
    const late = pool.fetch(`${host.origin}/silent`, post("", "{}", AbortSignal.timeout(100)));
    await expect(late).rejects.toMatchObject({ name: "TimeoutError" });
    pool.close();
});

test("whatever cannot go over a kept connection goes by the plain fetch: http by default, and a host it cannot open one to", async () => {
    const calls: string[] = [];
    const plain = async (url: string): Promise<Response> => {
        calls.push(url);
        return new Response("plain", { status: 200 });
    };
    // The default keeps https alone: a loopback daemon's http goes by fetch untouched.
    expect(await (await h2Pool(plain).fetch("http://127.0.0.1:1/s2s/inbox", post("", "{}"))).text()).toBe("plain");
    // Nothing listening where the connection would open; a TLS host that will not speak h2 fails the same way, refusing
    // the protocol before the connection is up. That request and the next go by fetch, which says what is wrong.
    const gone: Server = createHttp1Server();
    await new Promise<void>((resolve) => gone.listen(0, "127.0.0.1", resolve));
    const origin = originOf(gone);
    await new Promise((resolve) => gone.close(resolve));
    const pool = h2Pool(plain, { kept: () => true });
    expect(await (await pool.fetch(`${origin}/a`, post("", "{}"))).text()).toBe("plain");
    expect(await (await pool.fetch(`${origin}/b`, post("", "{}"))).text()).toBe("plain");
    // A request that follows redirects is fetch's to make.
    const host = await far();
    expect(await (await pool.fetch(`${host.origin}/c`, { method: "GET" })).text()).toBe("plain");
    expect(calls).toEqual(["http://127.0.0.1:1/s2s/inbox", `${origin}/a`, `${origin}/b`, `${host.origin}/c`]);
    expect(pool.size()).toBe(0);
});

test("a connection unused past its idle time is closed, and the next request opens another", async () => {
    const host = await far();
    let clock = 0;
    const pool = h2Pool(unexpected, { kept: () => true, pingMs: 20, idleMs: 60_000, now: () => clock });
    await (await pool.fetch(`${host.origin}/a`, post("", "1"))).text();
    // Pinged while it is wanted; a minute on the pool's clock with nothing sent, and the next look closes it.
    clock += 60_000;
    await waitFor(() => expect(pool.size()).toBe(0));
    await (await pool.fetch(`${host.origin}/b`, post("", "2"))).text();
    expect(host.sessions).toBe(2);
    pool.close();
});
