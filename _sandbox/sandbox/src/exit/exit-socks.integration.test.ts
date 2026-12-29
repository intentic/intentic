import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import { freePort } from "@intentic/base/fs";
import { SETTLES } from "@intentic/testing/bun";
import { startSocks, socksConnect, type SocksHandle } from "./exit-socks.js";

// Exercises the proxy as a real SOCKS5 server over loopback: bugs like a fragmented greeting only show on a socket.
// `localAddress` stands in for a tunnel address; everything else is the same code a real exit runs.

// Torn down last-opened-first, and every socket registered at birth: `server.close()` waits on its connections, so one
// client socket outliving the proxy it rode hangs the hook for its whole timeout instead of failing the test.
const opened: (() => unknown)[] = [];

afterEach(async () => {
    for (const close of opened.splice(0).toReversed()) {
        await close();
    }
});

const GREETING = Buffer.from([5, 1, 0]);
const CONNECT = 1;
const BIND = 2;

// Rejects where the socket stays open, rather than hanging the test.
const closed = (socket: Socket): Promise<unknown> => once(socket, "close", { signal: AbortSignal.timeout(SETTLES.timeout) });

const requestFor = (port: number, command = CONNECT): Buffer => {
    const request = Buffer.from([5, command, 0, 1, 127, 0, 0, 1, 0, 0]);
    request.writeUInt16BE(port, 8);
    return request;
};

const echoServer = async (): Promise<{ port: number; server: Server }> => {
    const server = createServer((socket) => {
        opened.push(() => socket.destroy());
        socket.on("error", () => socket.destroy());
        socket.pipe(socket);
    });
    opened.push(() => server.close());
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return { port: (server.address() as AddressInfo).port, server };
};

const proxy = async (port?: number): Promise<SocksHandle> => {
    const handle = await startSocks({
        port: port ?? (await freePort()),
        localAddress: "127.0.0.1",
        // No resolver is reachable in a test; a hostname target must fail rather than hang.
        resolver: { servers: [], localAddress: "127.0.0.1" },
    });
    opened.push(() => handle.close());
    return handle;
};

// The first `count` bytes to arrive, however they were split; what came if the socket closed before them.
const received = (socket: Socket, count: number): Promise<Buffer> =>
    new Promise((resolve) => {
        let seen = Buffer.alloc(0);
        socket.on("close", () => resolve(seen));
        socket.on("data", (chunk: Buffer) => {
            seen = Buffer.concat([seen, chunk]);
            if (seen.length >= count) {
                resolve(seen);
            }
        });
    });

const client = async (proxyPort: number): Promise<Socket> => {
    const socket = connect({ host: "127.0.0.1", port: proxyPort, noDelay: true });
    opened.push(() => socket.destroy());
    await once(socket, "connect");
    return socket;
};

const greeted = async (proxyPort: number): Promise<Socket> => {
    const socket = await client(proxyPort);
    socket.write(GREETING);
    await once(socket, "data");
    return socket;
};

test("bytes written right behind the request, before its reply, reach the far side and come back", async () => {
    const target = await echoServer();
    const socket = await greeted((await proxy()).port);
    socket.write(Buffer.concat([requestFor(target.port), Buffer.from("early")]));
    expect((await received(socket, 15)).subarray(10).toString("utf8")).toBe("early");
});

test("a handshake split anywhere still completes", async () => {
    // TCP may split anywhere; a reader assuming one chunk per SOCKS field breaks against a real client.
    const target = await echoServer();
    const socket = await client((await proxy()).port);
    const answered = received(socket, 12);
    for (const byte of [...GREETING, ...requestFor(target.port)]) {
        await new Promise((sent) => socket.write(Buffer.from([byte]), sent));
        // A turn of the event loop, in which the proxy reads this byte alone.
        await setImmediate();
    }
    expect([...(await answered).subarray(0, 4)]).toEqual([5, 0, 5, 0]);
});

test("an unsupported command is refused with its SOCKS code, not a dropped connection", async () => {
    const socket = await greeted((await proxy()).port);
    socket.write(requestFor(80, BIND));
    // 0x07 = command not supported.
    expect([...(await received(socket, 10)).subarray(0, 2)]).toEqual([5, 7]);
});

test("a port already in use fails with the recovery, not an errno", async () => {
    const { port } = await proxy();
    await expect(proxy(port)).rejects.toThrow(/Rename the exit/);
});

test("a connection ends on both sides, whether the proxy closes or the client resets", async () => {
    const target = await echoServer();
    const handle = await proxy();
    const connected = async (): Promise<{ near: Socket; far: Socket }> => {
        const near = await greeted(handle.port);
        const accepted = once(target.server, "connection");
        near.write(requestFor(target.port));
        await once(near, "data");
        const [far] = (await accepted) as [Socket];
        return { near, far };
    };
    const reset = await connected();
    const farClosed = closed(reset.far);
    reset.near.resetAndDestroy();
    await farClosed;
    expect(reset.far.destroyed).toBe(true);

    // An exit going down takes its tunnel with it: a socket left piping into it would hang.
    const riding = await connected();
    const nearClosed = closed(riding.near);
    await handle.close();
    await nearClosed;
    expect(riding.near.destroyed).toBe(true);
});

test("the client half reads a refusal the server half writes", async () => {
    // socksConnect is what the observation uses on a tor exit. Our server has no resolver here, so the name is refused.
    const { port } = await proxy();
    await expect(socksConnect(port, "example.invalid", 80)).rejects.toThrow("SOCKS reply 4");
});
