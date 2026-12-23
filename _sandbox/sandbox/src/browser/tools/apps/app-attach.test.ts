import { createServer, type Server } from "node:http";
import { freePort } from "@intentic/base/fs";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { type AppEndpoint, appAttachmentOf, appEndpointOf, type AttachRouter, createAppAttachment, drivesApp, ownBrowserReason, probeApp } from "./app-attach.js";
import { onScreenBrowserOf, type ScreenBrowserGate } from "./screen-browser-gate.js";
import type { SiteFilterOptions } from "./site-filter-proxy.js";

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
        expect(said(connected)).toMatch(/^### Connected\nThe browser_\* calls on this server that name no `account` now drive Electron 45\.5\.0 at 127\.0\.0\.1:\d+ \(1 window\)/);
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
        expect(tools[0]?.["description"]).toBe("Close the page\n\nWhile browser_connect has an app attached, this call naming no `account` detaches from the app instead and leaves it running.");
        const inert = appAttachmentOf(undefined);
        expect(inert.tools(listed)).toEqual(listed);
        expect(inert.owner()).toBeUndefined();
    });
});

// The sandbox's browser on the owner's screen: bin/on-screen starts it with a `_on-screen-<browser>` profile under the
// sandbox's browser profiles, and it holds whatever they sign into, so it is attached only through the site filter
// (site-filter-proxy.ts, tested on its own against a fake browser) and only once the owner allowed a site.
const PROFILES = `${WORKSPACE_ROOT}/.intentic/local/browser`;
const ON_SCREEN = [`/usr/lib/chromium/chromium --remote-debugging-port=9333 --user-data-dir=${PROFILES}/_on-screen-chromium about:blank`, "bash /opt/sandbox/bin/on-screen chromium"];
const FILTER_SOCKET = "ws://127.0.0.1:1/devtools/browser/filter";

// The owner's list as given, a watcher the test can fire, and a stand-in filter recording how it was started.
const screenGate = (access: ScreenBrowserAccess, failing?: string) => {
    const listeners = new Set<(next: ScreenBrowserAccess) => void>();
    const started: SiteFilterOptions[] = [];
    const pending: string[] = [];
    const counts = { rechecks: 0, closed: 0 };
    const gate: ScreenBrowserGate = {
        profilesDir: PROFILES,
        marker: "An agent of test-sandbox is using this page",
        sites: {
            get: async () => access,
            watch: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        startFilter: async (options) => {
            if (failing !== undefined) {
                throw new Error(failing);
            }
            started.push(options);
            return {
                endpoint: FILTER_SOCKET,
                recheck: () => (counts.rechecks += 1),
                notes: () => pending.splice(0),
                close: async () => {
                    counts.closed += 1;
                },
            };
        },
    };
    return { gate, listeners, started, pending, counts };
};
const allowing = (...sites: string[]): ScreenBrowserAccess => ({ paused: false, sites: sites.map((site) => ({ site, addedAt: "2026-12-08T10:00:00.000Z" })) });

describe("the sandbox's browser on the owner's screen", () => {
    it("is told apart by an on-screen profile under the sandbox's browser profiles, and nothing else", () => {
        expect(onScreenBrowserOf(ON_SCREEN, PROFILES)).toBe("chromium");
        expect(onScreenBrowserOf([`chrome --user-data-dir ${PROFILES}/_on-screen-chrome/ --remote-debugging-port=0`], PROFILES)).toBe("chrome");
        expect(onScreenBrowserOf([`chrome --user-data-dir=${PROFILES}/../browser/_on-screen-chrome`], PROFILES)).toBe("chrome");
        for (const other of [
            ["electron /app --remote-debugging-port=9222"],
            [`chrome --user-data-dir=/tmp/_on-screen-chrome`],
            [`chrome --user-data-dir=${PROFILES}/_own`],
            [`chrome --user-data-dir=${PROFILES}/work-account`],
            [`chrome --user-data-dir=${PROFILES}`],
            // Only the listener's own command line counts, not an ancestor's.
            ["electron /app --remote-debugging-port=9222", `chrome --user-data-dir=${PROFILES}/_on-screen-chromium`],
        ]) {
            expect(onScreenBrowserOf(other, PROFILES)).toBeUndefined();
        }
    });

    it("is refused, naming where the owner allows sites, with no gate, no site allowed, agents paused, or a filter that cannot start", async () => {
        const door = await appDoor();
        const connect = callOf("browser_connect", { endpoint: String(door.port) });
        const router = fakeRouter();
        const attached: string[] = [];
        const attach = async (socket: string): Promise<{ readonly refusal: string }> => {
            attached.push(socket);
            return { refusal: "unused" };
        };
        // A router built with no gate behaves as before for every app but this one.
        const ungated = createAppAttachment({ attach, commandsOf: async () => ON_SCREEN });
        expect(said(await ungated.handle(connect, router))).toContain("cannot ask which sites the owner lets agents use");

        const empty = screenGate({ paused: false, sites: [] });
        const answer = await createAppAttachment({ attach, commandsOf: async () => ON_SCREEN, screenBrowser: empty.gate }).handle(connect, router);
        expect(ResultSchema.parse(answer?.result).isError).toBe(true);
        expect(said(answer)).toContain("they have not let agents use any site in it yet");
        expect(said(answer)).toContain('Sandbox ▸ Access ▸ Allowed ("Sandbox browser on your screen")');
        expect(said(answer)).toContain("Only the owner can allow sites");
        expect(empty.started).toEqual([]);

        const paused = screenGate({ ...allowing("github.com"), paused: true });
        expect(said(await createAppAttachment({ attach, commandsOf: async () => ON_SCREEN, screenBrowser: paused.gate }).handle(connect, router))).toContain("The owner has paused agents in this sandbox's browser on their screen");
        expect(paused.started).toEqual([]);

        const broken = screenGate(allowing("github.com"), "socket hang up");
        expect(said(await createAppAttachment({ attach, commandsOf: async () => ON_SCREEN, screenBrowser: broken.gate }).handle(connect, router))).toContain("did not answer on its DevTools socket (socket hang up)");

        expect(router.lines).toEqual([]);
        expect(attached).toEqual([]);
    });

    it("is driven through the filter on the owner's sites, follows their list, tells the agent what was taken away, and stops the filter on detach", async () => {
        const door = await appDoor();
        const key = `app@127.0.0.1:${String(door.port)}`;
        const screen = screenGate(allowing("github.com", "docs.rs"));
        const attached: string[] = [];
        const attach = async (socket: string): Promise<{ readonly refusal: string }> => {
            attached.push(socket);
            return { refusal: "unused" };
        };
        const attachment = createAppAttachment({ attach, commandsOf: async () => ON_SCREEN, screenBrowser: screen.gate });
        const router = fakeRouter();

        const connected = said(await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), router));
        expect(connected).toMatch(/^### Connected\nThe browser_\* calls on this server that name no `account` now drive this sandbox's browser on the owner's screen \(Electron 45\.5\.0\)/);
        expect(connected).toContain("for the sites they let agents use: github.com, docs.rs");
        expect(connected).toContain("the owner sees a marker on each page you hold");
        await attachment.prepare(key);
        // The backend connects to the filter, which alone holds the browser's own socket.
        expect(attached).toEqual([FILTER_SOCKET]);
        expect(screen.started).toHaveLength(1);
        const options = screen.started[0];
        expect(options?.upstream).toBe(socketOf(door));
        expect(options?.marker).toBe("An agent of test-sandbox is using this page");
        expect(options?.policy()).toEqual({ paused: false, sites: ["github.com", "docs.rs"] });
        expect(options?.refusal("bank.example")).toContain("bank.example is not one of the sites the owner lets agents use");

        // The owner's change reaches the running filter at once.
        for (const listener of screen.listeners) {
            listener({ ...allowing("github.com"), paused: true });
        }
        expect(options?.policy()).toEqual({ paused: true, sites: ["github.com"] });
        expect(screen.counts.rechecks).toBe(1);

        // What the filter has to say goes before the next answer, once.
        const answer: RpcMessage = { jsonrpc: "2.0", id: 9, result: { content: [{ type: "text", text: "### Page state" }] } };
        screen.pending.push("A page you held in the owner's browser went to bank.example, so it was taken out of your reach.");
        expect(said(attachment.noted(answer))).toBe("A page you held in the owner's browser went to bank.example, so it was taken out of your reach.\n### Page state");
        expect(attachment.noted(answer)).toBe(answer);
        const failed: RpcMessage = { jsonrpc: "2.0", id: 9, error: { code: -32_000, message: "gone" } };
        screen.pending.push("note");
        expect(attachment.noted(failed)).toBe(failed);

        expect(said(await attachment.handle(callOf("browser_disconnect"), router))).toMatch(/^### Disconnected/);
        expect(screen.counts.closed).toBe(1);
        expect(screen.listeners.size).toBe(0);

        // Connected again, it starts over from the list as it stands; the turn's end stops it too.
        await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), router);
        expect(screen.started).toHaveLength(2);
        attachment.close();
        expect(screen.counts.closed).toBe(2);
        expect(screen.listeners.size).toBe(0);
    });

    it("leaves every other app as it was, gate or no gate", async () => {
        const door = await appDoor();
        const screen = screenGate(allowing("github.com"));
        const attached: string[] = [];
        const attach = async (socket: string): Promise<{ readonly refusal: string }> => {
            attached.push(socket);
            return { refusal: "unused" };
        };
        const attachment = createAppAttachment({ attach, commandsOf: async () => ["electron /app --remote-debugging-port=9222"], screenBrowser: screen.gate });
        const connected = said(await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), fakeRouter()));
        expect(connected).toMatch(/now drive Electron 45\.5\.0 at 127\.0\.0\.1:\d+ \(1 window\)/);
        await attachment.prepare(`app@127.0.0.1:${String(door.port)}`);
        expect(attached).toEqual([socketOf(door)]);
        expect(screen.started).toEqual([]);
    });
});
