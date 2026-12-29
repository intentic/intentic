// Slack as far as Socket Mode goes, served on this machine: the Web API's two calls that make a connection, and the
// WebSocket whose URL the second one hands out. Excluded from the build.

const HELLO = JSON.stringify({ type: "hello" });
export const REFRESH = JSON.stringify({ type: "disconnect", reason: "refresh_requested" });

export const refusal = (error: string): Response => Response.json({ ok: false, error });

export interface FakeSlack {
    // Where Slack's own address is answered instead, as the harness of a gateway's process takes it.
    readonly redirects: Readonly<Record<string, string>>;
    // Every socket Slack opened, oldest first.
    readonly sockets: readonly Bun.ServerWebSocket<undefined>[];
    // How often it was asked for one.
    readonly asked: () => number;
    // What an ask with this app-level token is answered in place of a socket's URL; undefined lets it have one.
    answers: (appToken: string) => Response | Promise<Response> | undefined;
    readonly stop: () => Promise<void>;
}

export const fakeSlack = (): FakeSlack => {
    const sockets: Bun.ServerWebSocket<undefined>[] = [];
    let asked = 0;
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request, serving) => {
            const { pathname } = new URL(request.url);
            if (pathname === "/socket") {
                return serving.upgrade(request, { data: undefined }) ? undefined : new Response("a WebSocket was expected", { status: 400 });
            }
            if (pathname === "/api/auth.test") {
                return Response.json({ ok: true, user_id: "U0BOT" }, { headers: { "x-oauth-scopes": "files:read" } });
            }
            asked += 1;
            const instead = await slack.answers((request.headers.get("authorization") ?? "").replace("Bearer ", ""));
            return instead ?? Response.json({ ok: true, url: `ws://127.0.0.1:${String(serving.port)}/socket` });
        },
        websocket: {
            open: (socket) => {
                sockets.push(socket);
                socket.send(HELLO);
            },
            message: () => undefined,
        },
    });
    const slack: FakeSlack = {
        redirects: { "https://slack.com": `http://127.0.0.1:${String(server.port)}` },
        sockets,
        asked: () => asked,
        answers: () => undefined,
        stop: () => server.stop(true),
    };
    return slack;
};
