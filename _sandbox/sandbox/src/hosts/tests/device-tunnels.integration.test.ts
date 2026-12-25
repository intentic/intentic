import { once } from "node:events";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { createAdaptorServer, type WebSocketServerLike } from "@hono/node-server";
import type { DialLoopback } from "@intentic/sandbox-contract/schemas/device-artifacts";
import { Hono } from "hono";
import type { Logger } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import type { HostHub } from "../host-peer.js";
import { createDeviceTunnels, type DeviceTunnels } from "../device-tunnels.js";

/* A `devices reach` tunnel over real sockets: a program in the sandbox connects to the tunnel's port, the daemon asks the
   (fake) device to dial back, the device connects its own "local" server and opens the WebSocket with its ticket, and
   bytes flow both ways. The device here does what the machine's tunnel.ts does, with the `ws` client. */

const logger = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;

const listen = async (server: Server): Promise<number> => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as AddressInfo).port;
};

// The device's own program: an echo server that answers each line upper-cased.
const deviceProgram = createServer((socket) => socket.on("data", (chunk) => socket.write(chunk.toString().toUpperCase())));
let deviceProgramPort = 0;

interface Stood {
    readonly tunnels: DeviceTunnels;
    readonly dialled: DialLoopback[];
    readonly daemonPort: number;
    readonly close: () => Promise<void>;
}

const stand = async (device: { online?: boolean; features?: string[]; refuse?: string } = {}): Promise<Stood> => {
    const dialled: DialLoopback[] = [];
    let daemonPort = 0;
    const client = {
        // What the machine does: dial its own port (or the host it was named), then the daemon's tunnel route with the
        // ticket, and pump.
        dialLoopback: async (input: DialLoopback): Promise<{ ok: true }> => {
            dialled.push(input);
            if (device.refuse !== undefined) {
                throw new Error(device.refuse);
            }
            const local: Socket = connect(input.port, input.host ?? "127.0.0.1");
            await once(local, "connect");
            const ws = new WebSocket(`ws://127.0.0.1:${daemonPort}/system/hosts/tunnel`, { headers: { "x-intentic-tunnel": input.ticket } });
            await once(ws, "open");
            local.on("data", (chunk) => ws.send(chunk));
            ws.on("message", (data) => local.write(data as Buffer));
            local.on("close", () => ws.close());
            ws.on("close", () => local.destroy());
            return { ok: true };
        },
    };
    const hub = {
        client: (id: string) => (id === "pc" && device.online !== false ? client : undefined),
        state: () => ({ online: device.online !== false, facts: { features: device.features ?? ["programs"] } }),
    } as unknown as HostHub;
    const tunnels = createDeviceTunnels({ hub: () => hub, logger });
    const app = new Hono();
    app.get("/system/hosts/tunnel", tunnels.route);
    const sockets = new WebSocketServer({ noServer: true }) as unknown as WebSocketServerLike;
    const server = createAdaptorServer({ fetch: app.fetch, websocket: { server: sockets } });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    daemonPort = (server.address() as AddressInfo).port;
    return {
        tunnels,
        dialled,
        daemonPort,
        close: async () => {
            tunnels.closeAll();
            (sockets as unknown as WebSocketServer).close();
            await new Promise<void>((done) => server.close(() => done()));
        },
    };
};

// One exchange through the sandbox end of a tunnel.
const ask = async (port: number, text: string): Promise<string> => {
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.write(text);
    const [answer] = (await once(socket, "data")) as [Buffer];
    socket.destroy();
    return answer.toString();
};

beforeAll(async () => {
    deviceProgramPort = await listen(deviceProgram);
});
afterAll(() => {
    deviceProgram.close();
});

test("a connection to the sandbox end reaches the device's own port, both ways, through a one-time ticket", async () => {
    const stood = await stand();
    try {
        // Asked for twice at once, as a network disk and a command may: one tunnel, one port.
        const [tunnel, same] = await Promise.all([stood.tunnels.open("pc", deviceProgramPort, 0), stood.tunnels.open("pc", deviceProgramPort, 0)]);
        expect(same).toEqual(tunnel);
        const { localPort } = tunnel;
        expect(tunnel).toMatchObject({ device: "pc", devicePort: deviceProgramPort, url: `http://127.0.0.1:${localPort}` });
        expect(await ask(localPort, "hello from the sandbox")).toBe("HELLO FROM THE SANDBOX");
        expect(await ask(localPort, "again")).toBe("AGAIN");
        // Each connection had its own ticket, and it named the device's port.
        expect(stood.dialled.map((call) => call.port)).toEqual([deviceProgramPort, deviceProgramPort]);
        expect(new Set(stood.dialled.map((call) => call.ticket)).size).toBe(2);
        expect(stood.tunnels.ports().has(localPort)).toBe(true);
        expect(await stood.tunnels.close("pc", deviceProgramPort)).toBe(true);
        expect(stood.tunnels.list()).toEqual([]);
    } finally {
        await stood.close();
    }
});

test("a WebSocket with no ticket, or one already spent, is turned away", async () => {
    const stood = await stand();
    try {
        const { localPort: free } = await stood.tunnels.open("pc", deviceProgramPort, 0);
        expect(await ask(free, "x")).toBe("X");
        for (const ticket of ["", "0".repeat(48), stood.dialled[0]?.ticket ?? ""]) {
            const ws = new WebSocket(`ws://127.0.0.1:${stood.daemonPort}/system/hosts/tunnel`, { headers: { "x-intentic-tunnel": ticket } });
            const [code] = (await once(ws, "close")) as [number];
            expect(code).toBe(1008);
        }
    } finally {
        await stood.close();
    }
});

test("an offline device, one too old, and a busy sandbox port are refused before anything listens", async () => {
    const offline = await stand({ online: false });
    await expect(offline.tunnels.open("pc", deviceProgramPort, 0)).rejects.toThrow("not connected");
    await offline.close();
    const old = await stand({ features: [] });
    await expect(old.tunnels.open("pc", deviceProgramPort, 0)).rejects.toThrow("too old");
    await old.close();
    const loopbackOnly = await stand({ features: ["programs"] });
    await expect(loopbackOnly.tunnels.open("pc", deviceProgramPort, 0, { host: "127.0.0.1" })).rejects.toThrow("too old to reach a host on its network");
    await loopbackOnly.close();
    const busy = createServer();
    const taken = await listen(busy);
    const stood = await stand();
    await expect(stood.tunnels.open("pc", deviceProgramPort, taken)).rejects.toThrow(`port ${taken} is already in use`);
    await stood.close();
    busy.close();
});

test("a device that refuses to dial costs that one connection, which is closed, and the tunnel says what it said", async () => {
    const stood = await stand({ refuse: "Run commands is off" });
    try {
        const { localPort: free } = await stood.tunnels.open("pc", 1, 0);
        const socket = connect(free, "127.0.0.1");
        await once(socket, "connect");
        await once(socket, "close");
        expect(stood.dialled).toHaveLength(1);
        expect(stood.tunnels.list()[0]?.failure).toBe("Run commands is off");
    } finally {
        await stood.close();
    }
});

test("closing a tunnel with a connection still open returns at once and cuts that connection, rather than waiting on it", async () => {
    const stood = await stand();
    try {
        const { localPort: free } = await stood.tunnels.open("pc", deviceProgramPort, 0);
        // A connection left open, the way a test's keep-alive client or a held stream is.
        const socket = connect(free, "127.0.0.1");
        await once(socket, "connect");
        socket.write("still here");
        await once(socket, "data");
        const cut = once(socket, "close");
        expect(await stood.tunnels.close("pc", deviceProgramPort)).toBe(true);
        await cut;
        expect(stood.tunnels.list()).toEqual([]);
    } finally {
        await stood.close();
    }
});

// (2026-11-10) A host the device's network reaches: the device is asked to dial that host, the sandbox end takes any free
// port when asked for 0, and the tunnel is its own beside a loopback tunnel to the same port.
test("a host target asks the device to dial that host, on a sandbox port of the daemon's own choosing", async () => {
    const stood = await stand({ features: ["programs", "reach-network"] });
    try {
        const { localPort: free } = await stood.tunnels.open("pc", deviceProgramPort, 0);
        const tunnel = await stood.tunnels.open("pc", deviceProgramPort, 0, { host: "127.0.0.1" });
        expect(tunnel).toMatchObject({ device: "pc", host: "127.0.0.1", devicePort: deviceProgramPort, url: `http://127.0.0.1:${tunnel.localPort}` });
        expect(tunnel.localPort).not.toBe(0);
        expect(tunnel.localPort).not.toBe(free);
        expect(await ask(tunnel.localPort, "share")).toBe("SHARE");
        expect(stood.dialled.at(-1)).toMatchObject({ port: deviceProgramPort, host: "127.0.0.1" });
        // Asked again, the same tunnel; closed by its host, the loopback one stays.
        expect((await stood.tunnels.open("pc", deviceProgramPort, 0, { host: "127.0.0.1" })).localPort).toBe(tunnel.localPort);
        expect(await stood.tunnels.close("pc", deviceProgramPort, "127.0.0.1")).toBe(true);
        expect(stood.tunnels.list().map((each) => each.host)).toEqual([undefined]);
    } finally {
        await stood.close();
    }
});

test("a standing tunnel listens while the device is away, refuses its connections until it is back, then carries them", async () => {
    const device = { online: false, features: ["programs", "reach-network"] };
    const stood = await stand(device);
    try {
        const tunnel = await stood.tunnels.open("pc", deviceProgramPort, 0, { host: "127.0.0.1", standing: true });
        const early = connect(tunnel.localPort, "127.0.0.1");
        await once(early, "connect");
        await once(early, "close");
        expect(stood.dialled).toEqual([]);
        device.online = true;
        expect(await ask(tunnel.localPort, "back")).toBe("BACK");
    } finally {
        await stood.close();
    }
});
