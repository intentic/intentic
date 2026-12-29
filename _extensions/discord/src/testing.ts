import { localOnly } from "@intentic/connector-runtime/testing";
import { DefaultRestOptions, GatewayOpcodes } from "discord.js";

// Discord as far as a bot's connection goes, served on this machine: the one REST call that hands out the gateway's
// address, and the gateway itself, which lets a bot in, resumes its session and holds one server with a voice channel.
// Excluded from the build.

export const VOICE_CHANNEL = "20";
const SERVER = {
    id: "10",
    name: "Acme",
    unavailable: false,
    roles: [{ id: "10", name: "@everyone", permissions: "0", position: 0 }],
    members: [{ user: { id: "1", username: "acme-bot" }, roles: [] }],
    channels: [{ id: VOICE_CHANNEL, type: 2, name: "standup", permission_overwrites: [], position: 0, bitrate: 64_000, user_limit: 0 }],
    emojis: [],
    voice_states: [],
    presences: [],
    threads: [],
    stage_instances: [],
};

interface Packet {
    readonly op: number;
    readonly d: { readonly token?: string; readonly channel_id?: string | null } | null;
}

export interface FakeDiscord {
    // Where Discord's own address is answered instead, as the harness of a gateway's process takes it.
    readonly redirects: Readonly<Record<string, string>>;
    // Every connection taken, oldest first, and every packet a bot sent.
    readonly sockets: readonly Bun.ServerWebSocket<undefined>[];
    readonly packets: readonly Packet[];
    // Whether a connection is taken at all: an outage while it is not.
    up: boolean;
    // The code a bot with this token is closed with instead of let in; undefined lets it in.
    refuses: (token: string) => number | undefined;
    // Discord ending the newest connection, as it does when it moves a bot to another machine.
    readonly drop: () => void;
    readonly stop: () => Promise<void>;
}

export const fakeDiscord = (): FakeDiscord => {
    const sockets: Bun.ServerWebSocket<undefined>[] = [];
    const packets: Packet[] = [];
    const send = (socket: Bun.ServerWebSocket<undefined>, ...sent: object[]): void => sent.forEach((packet) => socket.send(JSON.stringify(packet)));
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request, serving) => {
            const gateway = `ws://127.0.0.1:${String(serving.port)}`;
            if (new URL(request.url).pathname.endsWith("/gateway/bot")) {
                const session_start_limit = { total: 1_000, remaining: 999, reset_after: 0, max_concurrency: 1 };
                return Response.json({ url: gateway, shards: 1, session_start_limit });
            }
            return discord.up && serving.upgrade(request, { data: undefined }) ? undefined : new Response("out of service", { status: 503 });
        },
        websocket: {
            open: (socket) => {
                sockets.push(socket);
                send(socket, { op: GatewayOpcodes.Hello, d: { heartbeat_interval: 45_000 } });
            },
            message: (socket, raw) => {
                // SAFETY: the client sends every packet as a JSON object of this shape.
                const packet = JSON.parse(String(raw)) as Packet;
                packets.push(packet);
                if (packet.op === GatewayOpcodes.Heartbeat) {
                    send(socket, { op: GatewayOpcodes.HeartbeatAck });
                    return;
                }
                if (packet.op !== GatewayOpcodes.Identify && packet.op !== GatewayOpcodes.Resume) {
                    return;
                }
                const code = discord.refuses(packet.d?.token ?? "");
                if (code !== undefined) {
                    socket.close(code);
                } else if (packet.op === GatewayOpcodes.Resume) {
                    send(socket, { op: GatewayOpcodes.Dispatch, t: "RESUMED", s: 3, d: {} });
                } else {
                    const user = { id: "1", username: "acme-bot" };
                    const session = {
                        session_id: "s1",
                        resume_gateway_url: `ws://127.0.0.1:${String(server.port)}`,
                        application: { id: "1", flags: 0 },
                    };
                    send(
                        socket,
                        {
                            op: GatewayOpcodes.Dispatch,
                            t: "READY",
                            s: 1,
                            d: { v: 10, user, guilds: [{ id: SERVER.id, unavailable: true }], ...session },
                        },
                        { op: GatewayOpcodes.Dispatch, t: "GUILD_CREATE", s: 2, d: SERVER },
                    );
                }
            },
        },
    });
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const discord: FakeDiscord = {
        redirects: { "https://discord.com": origin },
        sockets,
        packets,
        up: true,
        refuses: () => undefined,
        drop: () => sockets.at(-1)?.close(1001),
        stop: () => server.stop(true),
    };
    return discord;
};

// The same Discord for a client in this process. discord.js takes its `fetch` when it is loaded, so the request
// it makes by default is replaced instead, for the rest of the file: no client here is to reach the real one.
export const stubDiscord = (): FakeDiscord => {
    const discord = fakeDiscord();
    const local = localOnly(discord.redirects);
    Object.assign(DefaultRestOptions, { makeRequest: (url: string, init: RequestInit) => local(url, init) });
    return discord;
};
