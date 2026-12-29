import timers from "node:timers/promises";
import { waitFor } from "@intentic/testing/bun";
import { closeSlackConnection, FatalSlackError, openSlackConnection, slackConnection, watchSlackConnection } from "./client.js";

// What a connection says of its Socket Mode socket, on the SDK's own client against a server here: the Web API's two
// calls, redirected at `fetch`, and the WebSocket whose URL the second one hands out.

const HELLO = JSON.stringify({ type: "hello" });
const REFRESH = JSON.stringify({ type: "disconnect", reason: "refresh_requested" });
const refusal = (error: string): Response => Response.json({ ok: false, error });

type Answer = () => Response | Promise<Response>;

let server: ReturnType<typeof Bun.serve> | undefined;

// Slack, and the connection the gateway holds to it: `reopened` answers each reconnect's ask for a socket.
const connected = async (reopened: (socketUrl: Answer) => Answer = (socketUrl) => socketUrl) => {
    const sockets: Bun.ServerWebSocket<unknown>[] = [];
    let asked = 0;
    server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request, serving) => {
            const { pathname } = new URL(request.url);
            if (pathname === "/socket") {
                return serving.upgrade(request, { data: undefined }) ? undefined : new Response("a WebSocket was expected", { status: 400 });
            }
            if (pathname === "/api/auth.test") {
                return Response.json({ ok: true, user_id: "U0BOT" });
            }
            const socketUrl = (): Response => Response.json({ ok: true, url: `ws://127.0.0.1:${String(serving.port)}/socket` });
            asked += 1;
            return asked === 1 ? socketUrl() : reopened(socketUrl)();
        },
        websocket: {
            open: (socket) => {
                sockets.push(socket);
                socket.send(HELLO);
            },
            message: () => undefined,
        },
    });
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const realFetch = globalThis.fetch;
    jest.spyOn(globalThis, "fetch").mockImplementation(
        Object.assign((url: RequestInfo | URL, init?: RequestInit) => realFetch(String(url).replace("https://slack.com", origin), init), {
            preconnect: realFetch.preconnect,
        }),
    );
    const connection = await openSlackConnection("slack", "xoxb-1", { mode: "socket", appToken: "xapp-1" });
    // What the gateway was told, in order: whether the connection hears Slack at each change, and why it was lost.
    const told: (boolean | Error)[] = [];
    watchSlackConnection(connection, {
        onChange: () => void told.push(connection.hearing()),
        onLost: (error) => void told.push(error),
    });
    return { connection, sockets, told, asked: () => asked };
};

beforeEach(() => {
    // The client waits five seconds and more before each reconnect.
    const realTimeout = timers.setTimeout;
    jest.spyOn(timers, "setTimeout").mockImplementation((_ms, value, options) => realTimeout(1, value, options));
});

afterEach(async () => {
    await closeSlackConnection("slack");
    await server?.stop(true);
    jest.restoreAllMocks();
});

test("a socket that ended is not hearing until the client has another, and says so at each turn", async () => {
    const slack = Promise.withResolvers<void>();
    const { connection, sockets, told } = await connected((socketUrl) => () => slack.promise.then(socketUrl));
    expect(connection.hearing()).toBe(true);
    sockets[0]?.close();
    await waitFor(() => expect(told).toEqual([false]));
    expect(slackConnection("slack")).toBe(connection);
    slack.resolve();
    await waitFor(() => expect(told).toEqual([false, true]));
});

test("a refresh, which opens the next socket before the last one ends, is no change", async () => {
    const { connection, sockets, told } = await connected();
    sockets[0]?.send(REFRESH);
    await waitFor(() => expect(sockets).toHaveLength(2));
    sockets[0]?.close();
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(connection.hearing()).toBe(true);
});

test.each(["invalid_auth", "not_authed", "account_inactive", "team_disabled", "user_removed_from_team"])(
    "a reconnect Slack refuses with %s takes the connection out of the pool and asks for a fresh token",
    async (code) => {
        const { sockets, told, asked } = await connected(() => () => refusal(code));
        sockets[0]?.close();
        await waitFor(() => expect(told).toHaveLength(2));
        expect(told).toEqual([
            false,
            new FatalSlackError(`Slack rejected the appToken (${code}): paste a fresh xapp- token on the Slack capability`),
        ]);
        expect(told[1]).toBeInstanceOf(FatalSlackError);
        expect(slackConnection("slack")).toBeUndefined();
        expect(asked()).toBe(2);
    },
);

test("a refused refresh leaves the socket that still hears, until Slack ends that one too", async () => {
    const { connection, sockets, told, asked } = await connected(() => () => refusal("invalid_auth"));
    sockets[0]?.send(REFRESH);
    await waitFor(() => expect(asked()).toBe(2));
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(slackConnection("slack")).toBe(connection);
    sockets[0]?.close();
    await waitFor(() => expect(told).toHaveLength(2));
    expect(slackConnection("slack")).toBeUndefined();
});

test("a connection the gateway closes itself says nothing", async () => {
    const { told, asked } = await connected();
    await closeSlackConnection("slack");
    await Bun.sleep(50);
    expect(told).toEqual([]);
    expect(asked()).toBe(1);
});
