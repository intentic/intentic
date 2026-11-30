import { createServer, type Server } from "node:http";
import { freePort } from "@intentic/base/fs";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { type AppEndpoint, appAttachmentOf, appEndpointOf, type AttachRouter, createAppAttachment, drivesApp, ownBrowserReason, probeApp } from "./app-attach.js";

// browser_connect's own decisions, with no browser: what an endpoint may be, which listeners are the sandbox's own
// browsers, what a DevTools door answering wrongly is told, and where calls go while an app is attached.

const servers: Server[] = [];
afterEach(() => {
    for (const server of servers.splice(0)) {
        server.close();
    }
});

interface DoorAnswers {
    readonly version?: unknown;
    readonly list?: unknown;
}

// A DevTools HTTP door answering `/json/version` and `/json/list` as given its own endpoint (so a socket can name its
// port); anything else 404s.
const devtools = async (answers: (door: AppEndpoint) => DoorAnswers): Promise<AppEndpoint> => {
    let door: AppEndpoint = { host: "127.0.0.1", port: 0 };
    const server = createServer((request, response) => {
        const said = answers(door);
        const body = request.url?.startsWith("/json/version") === true ? said.version : request.url?.startsWith("/json/list") === true ? said.list : undefined;
        response.statusCode = body === undefined ? 404 : 200;
        response.setHeader("content-type", "application/json");
        response.end(body === undefined ? "" : JSON.stringify(body));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    door = { host: "127.0.0.1", port: z.object({ port: z.number() }).parse(server.address()).port };
    return door;
};

const ELECTRON_VERSION = {
    "Browser": "Chrome/140.0.7339.41",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) app/1.0.0 Chrome/140.0.7339.41 Electron/45.5.0 Safari/537.36",
};
const socketOf = (endpoint: AppEndpoint): string => `ws://127.0.0.1:${String(endpoint.port)}/devtools/browser/0b5d`;
const WINDOWS = [
    { type: "page", title: "App", url: "file:///app/index.html" },
    { type: "service_worker", title: "worker", url: "file:///app/sw.js" },
];

// An Electron app's door, its socket on its own port.
const appDoor = async (): Promise<AppEndpoint> => devtools((door) => ({ version: { ...ELECTRON_VERSION, webSocketDebuggerUrl: socketOf(door) }, list: WINDOWS }));

const refusalOf = (result: ReturnType<typeof appEndpointOf> | Awaited<ReturnType<typeof probeApp>>): string => ("refusal" in result ? result.refusal : "");

describe("what browser_connect may name", () => {
    it("takes a port, host:port, or an http or ws URL on this sandbox's loopback", () => {
        expect(appEndpointOf("9222")).toEqual({ host: "127.0.0.1", port: 9222 });
        expect(appEndpointOf(" localhost:9333 ")).toEqual({ host: "127.0.0.1", port: 9333 });
        expect(appEndpointOf("http://127.0.0.1:9222/json/version")).toEqual({ host: "127.0.0.1", port: 9222 });
        expect(appEndpointOf("ws://127.0.0.1:9222/devtools/browser/0b5d")).toEqual({ host: "127.0.0.1", port: 9222 });
        expect(appEndpointOf("127.1.2.3:9000")).toEqual({ host: "127.1.2.3", port: 9000 });
        expect(appEndpointOf("http://[::1]:9222")).toEqual({ host: "[::1]", port: 9222 });
    });

    it("refuses anything off this sandbox's loopback, saying how to start the app here", () => {
        for (const endpoint of ["10.0.0.5:9222", "http://example.com:9222", "ws://127.0.0.1.nip.io:9222/devtools/browser/x", "0.0.0.0:9222", "http://me@host.example:9222"]) {
            expect(refusalOf(appEndpointOf(endpoint))).toMatch(/not this sandbox's loopback.*--remote-debugging-port/s);
        }
        expect(refusalOf(appEndpointOf("https://127.0.0.1:9222"))).toContain("plain http and ws");
        expect(refusalOf(appEndpointOf("localhost"))).toContain("name the port the app was started with");
        expect(refusalOf(appEndpointOf("70000"))).toContain("not a port or a URL");
        expect(refusalOf(appEndpointOf("  "))).toContain("--remote-debugging-port=9222");
    });
});

describe("the sandbox's own browsers", () => {
    it("are told apart from an app by the listener's command line and its ancestors'", () => {
        expect(ownBrowserReason(["/opt/chrome --intentic-owner-window --no-sandbox --remote-debugging-port=0"])).toContain("owner's own browser window");
        const backendLaunched = [
            "/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --remote-debugging-port=41234 --user-data-dir=/tmp/x",
            "/usr/bin/node /work/intentic/node_modules/.pnpm/@playwright+mcp@0.0.83/node_modules/@playwright/mcp/cli.js --config /tmp/c.json",
        ];
        expect(ownBrowserReason(backendLaunched)).toMatch(/own agent browsers.*`browser` server/s);
        expect(ownBrowserReason(["/tmp/electron/electron /work/app --remote-debugging-port=9222", "node /work/app/node_modules/.bin/electron .", "-zsh"])).toBeUndefined();
        expect(ownBrowserReason([])).toBeUndefined();
    });
});

describe("probing a DevTools door before any backend is started", () => {
    it("names the product, its windows and its browser socket", async () => {
        const door = await appDoor();
        expect(await probeApp(door)).toEqual({ socket: socketOf(door), product: "Electron 45.5.0", windows: 1 });
        const chromium = await devtools(() => ({ version: { Browser: "HeadlessChrome/140.0", webSocketDebuggerUrl: "ws://127.0.0.1:1/devtools/browser/a" }, list: WINDOWS }));
        expect(await probeApp(chromium)).toMatchObject({ product: "HeadlessChrome/140.0" });
    });

    it("refuses a closed port, a door that is not DevTools, a socket off loopback and an app with no window", async () => {
        const closed: AppEndpoint = { host: "127.0.0.1", port: await freePort() };
        expect(refusalOf(await probeApp(closed))).toMatch(/no app's DevTools answered there.*--remote-debugging-port=\d+/s);
        expect(refusalOf(await probeApp(await devtools(() => ({ version: { hello: "world" } }))))).toContain("not a DevTools endpoint");
        const elsewhere = await devtools(() => ({ version: { ...ELECTRON_VERSION, webSocketDebuggerUrl: "ws://10.0.0.5:9222/devtools/browser/0b5d" }, list: WINDOWS }));
        expect(refusalOf(await probeApp(elsewhere))).toContain("not on this sandbox's loopback");
        const windowless = await devtools(() => ({ version: { ...ELECTRON_VERSION, webSocketDebuggerUrl: "ws://127.0.0.1:9/devtools/browser/0b5d" }, list: [WINDOWS[1]] }));
        expect(refusalOf(await probeApp(windowless))).toContain("Electron 45.5.0 at http://127.0.0.1:");
        expect(refusalOf(await probeApp(windowless))).toContain("no window open yet");
    });
});

// A router standing in for browser-router.ts: every line it hands out answers a snapshot, or the failure given.
const fakeRouter = (failure?: string): AttachRouter & { readonly lines: string[]; readonly ended: string[] } => {
    const lines: string[] = [];
    const ended: string[] = [];
    return {
        lines,
        ended,
        line: async (owner) => {
            lines.push(owner);
            return {
                send: async () =>
                    failure === undefined
                        ? { jsonrpc: "2.0", result: { content: [{ type: "text", text: '### Snapshot\n- button "Press me" [ref=e2]' }] } }
                        : { jsonrpc: "2.0", result: { content: [{ type: "text", text: failure }], isError: true } },
            };
        },
        end: (owner) => ended.push(owner),
        closed: () => false,
    };
};

const ResultSchema = z.object({ content: z.array(z.object({ type: z.string(), text: z.string() })), isError: z.boolean().optional() });
const said = (answer: RpcMessage | undefined): string =>
    ResultSchema.parse(answer?.result)
        .content.map((block) => block.text)
        .join("\n");
const callOf = (name: string, args: Record<string, unknown> = {}, id = 7): RpcMessage => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

describe("an attached app", () => {
    it("takes every call until it is disconnected, and ending it ends the backend, never the app", async () => {
        const attached: string[] = [];
        const attach = async (socket: string): Promise<{ readonly refusal: string }> => {
            attached.push(socket);
            return { refusal: "unused" };
        };
        const attachment = createAppAttachment({ attach, commandsOf: async () => [] });
        const router = fakeRouter();
        const door = await appDoor();
        const key = `app@127.0.0.1:${String(door.port)}`;

        const connected = await attachment.handle(callOf("browser_connect", { endpoint: door.port }), router);
        expect(connected?.id).toBe(7);
        expect(said(connected)).toMatch(/^### Connected\nThe browser_\* tools on this server now drive Electron 45\.5\.0 at 127\.0\.0\.1:\d+ \(1 window\)/);
        expect(said(connected)).toContain('button "Press me" [ref=e2]');
        expect(router.lines).toEqual([key]);
        expect(attachment.owner()).toBe(key);
        expect(attachment.reserved(key)).toEqual({ port: door.port });
        await attachment.prepare(key);
        expect(attached).toEqual([socketOf(door)]);
        expect(attachment.prepare("web")).toBeUndefined();
        expect(await attachment.handle(callOf("browser_snapshot"), router)).toBeUndefined();

        const closed = await attachment.handle(callOf("browser_close"), router);
        expect(said(closed)).toContain("browser_close detached from Electron 45.5.0");
        expect(said(closed)).toContain("the app keeps running");
        expect(router.ended).toEqual([key]);
        expect(attachment.owner()).toBeUndefined();
        // With nothing attached, browser_close is the browser's own again.
        expect(await attachment.handle(callOf("browser_close"), router)).toBeUndefined();
        expect(said(await attachment.handle(callOf("browser_disconnect"), router))).toContain("No app is connected");
    });

    it("moves to a second app by ending the first one's backend", async () => {
        const attachment = createAppAttachment({ attach: async () => ({ refusal: "unused" }), commandsOf: async () => [] });
        const router = fakeRouter();
        const first = await appDoor();
        const second = await appDoor();
        await attachment.handle(callOf("browser_connect", { endpoint: `localhost:${String(first.port)}` }), router);
        await attachment.handle(callOf("browser_connect", { endpoint: `http://127.0.0.1:${String(second.port)}` }), router);
        expect(router.ended).toEqual([`app@127.0.0.1:${String(first.port)}`]);
        expect(attachment.owner()).toBe(`app@127.0.0.1:${String(second.port)}`);
        expect(said(await attachment.handle(callOf("browser_disconnect"), router))).toMatch(/^### Disconnected\nDetached from Electron 45\.5\.0/);
    });

    it("leaves nothing attached when the backend cannot attach, and refuses the sandbox's own browsers before probing", async () => {
        const attachment = createAppAttachment({ attach: async () => ({ refusal: "unused" }), commandsOf: async () => [] });
        const failing = fakeRouter("### Error\nbrowserType.connectOverCDP: Target page, context or browser has been closed");
        const door = await appDoor();
        const answer = await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), failing);
        expect(ResultSchema.parse(answer?.result).isError).toBe(true);
        expect(said(answer)).toMatch(/^Could not attach to Electron 45\.5\.0 at 127\.0\.0\.1:\d+: ### Error\nbrowserType\.connectOverCDP/);
        expect(failing.ended).toEqual([`app@127.0.0.1:${String(door.port)}`]);
        expect(attachment.owner()).toBeUndefined();

        const guarded = createAppAttachment({
            attach: async () => ({ refusal: "unused" }),
            commandsOf: async () => ["chrome --remote-debugging-port=41234", "node /x/node_modules/@playwright/mcp/cli.js"],
        });
        const router = fakeRouter();
        expect(said(await guarded.handle(callOf("browser_connect", { endpoint: "41234" }), router))).toContain("127.0.0.1:41234: it is one of this sandbox's own agent browsers");
        expect(router.lines).toEqual([]);
        const unscannable = createAppAttachment({ attach: async () => ({ refusal: "unused" }), commandsOf: async () => { throw new Error("EACCES /proc"); } });
        expect(said(await unscannable.handle(callOf("browser_connect", { endpoint: "41234" }), router))).toContain("could not tell what listens there (EACCES /proc)");
    });

    it("tells the session view whose `web` calls drive an app, until it detaches or the turn's router closes", async () => {
        const attachment = createAppAttachment({ attach: async () => ({ refusal: "unused" }), commandsOf: async () => [], conversationId: "conversation-app" });
        const router = fakeRouter();
        const door = await appDoor();
        expect(drivesApp("conversation-app", "mcp__web__browser_connect")).toBe(true);
        expect(drivesApp("conversation-app", "mcp__web__browser_snapshot")).toBe(false);
        await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), router);
        expect(drivesApp("conversation-app", "mcp__web__browser_snapshot")).toBe(true);
        expect(drivesApp("conversation-other", "mcp__web__browser_snapshot")).toBe(false);
        await attachment.handle(callOf("browser_disconnect"), router);
        expect(drivesApp("conversation-app", "mcp__web__browser_snapshot")).toBe(false);
        await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), router);
        attachment.close();
        expect(drivesApp("conversation-app", "mcp__web__browser_snapshot")).toBe(false);
    });

    it("lists browser_connect and browser_disconnect and says what browser_close does here; a router without it lists nothing new", () => {
        const listed = [{ name: "browser_close", description: "Close the page" }, { name: "browser_snapshot" }];
        const tools = createAppAttachment({ attach: async () => ({ refusal: "unused" }) }).tools(listed);
        expect(tools.map((tool) => tool.name)).toEqual(["browser_close", "browser_snapshot", "browser_connect", "browser_disconnect"]);
        expect(tools[0]?.["description"]).toBe("Close the page\n\nWhile browser_connect has an app attached, this detaches from the app instead and leaves it running.");
        const inert = appAttachmentOf(undefined);
        expect(inert.tools(listed)).toEqual(listed);
        expect(inert.owner()).toBeUndefined();
    });
});
