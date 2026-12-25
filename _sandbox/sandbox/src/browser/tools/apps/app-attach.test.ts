import { createServer, type Server } from "node:http";
import { freePort } from "@intentic/base/fs";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { type AppEndpoint, appEndpointOf, type AttachDeps, type AttachRouter, createAppAttachment, drivesApp, ownBrowserReason, probeApp } from "./app-attach.js";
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

test.each([
    ["9222", { host: "127.0.0.1", port: 9222 }],
    [" localhost:9333 ", { host: "127.0.0.1", port: 9333 }],
    ["http://127.0.0.1:9222/json/version", { host: "127.0.0.1", port: 9222 }],
    ["ws://127.0.0.1:9222/devtools/browser/0b5d", { host: "127.0.0.1", port: 9222 }],
    ["127.1.2.3:9000", { host: "127.1.2.3", port: 9000 }],
    ["http://[::1]:9222", { host: "[::1]", port: 9222 }],
])("browser_connect may name %j", (asked, endpoint) => {
    expect(appEndpointOf(asked)).toEqual(endpoint);
});

test.each([
    ...["10.0.0.5:9222", "http://example.com:9222", "ws://127.0.0.1.nip.io:9222/devtools/browser/x", "0.0.0.0:9222", "http://me@host.example:9222"].map((outside) => [outside, "not this sandbox's loopback"] as const),
    ["https://127.0.0.1:9222", "plain http and ws"],
    ["localhost", "name the port"],
    ["70000", "not a port or a URL"],
    ["  ", "--remote-debugging-port=9222"],
])("browser_connect may not name %j", (asked, why) => {
    expect(refusalOf(appEndpointOf(asked))).toContain(why);
});

test("the sandbox's own browsers are told apart from an app by the listener's command line and its ancestors'", () => {
    expect(ownBrowserReason(["/opt/chrome --intentic-owner-window --no-sandbox --remote-debugging-port=0"])).toContain("owner's own browser window");
    const backendLaunched = [
        "/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --remote-debugging-port=41234 --user-data-dir=/tmp/x",
        "/usr/bin/node /work/intentic/node_modules/.pnpm/@playwright+mcp@0.0.83/node_modules/@playwright/mcp/cli.js --config /tmp/c.json",
    ];
    expect(ownBrowserReason(backendLaunched)).toContain("own agent browsers");
    const bloodLaunched = [
        "/root/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome --remote-debugging-port=41235 --user-data-dir=/tmp/y",
        "/usr/local/bin/blood-cdp-mcp --config /tmp/c.json --headless",
    ];
    expect(ownBrowserReason(bloodLaunched)).toContain("own agent browsers");
    expect(ownBrowserReason(["/tmp/electron/electron /work/app --remote-debugging-port=9222", "node /work/app/node_modules/.bin/electron .", "-zsh"])).toBeUndefined();
    expect(ownBrowserReason([])).toBeUndefined();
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

// An attachment whose ports are a plain app's unless told otherwise, with the sockets its backends were pointed at.
const attachmentWith = (deps: Partial<AttachDeps> = {}) => {
    const attached: string[] = [];
    const attachment = createAppAttachment({
        attach: async (socket) => {
            attached.push(socket);
            return { refusal: "unused" };
        },
        commandsOf: async () => [],
        ...deps,
    });
    return { attachment, attached };
};

describe("an attached app", () => {
    it("takes every call until it is disconnected, and ending it ends the backend, never the app", async () => {
        const { attachment, attached } = attachmentWith();
        const router = fakeRouter();
        const door = await appDoor();
        const key = `app@127.0.0.1:${String(door.port)}`;

        const connected = await attachment.handle(callOf("browser_connect", { endpoint: door.port }), router);
        expect(connected?.id).toBe(7);
        expect(said(connected)).toContain('button "Press me" [ref=e2]');
        expect(router.lines).toEqual([key]);
        expect(attachment.owner()).toBe(key);
        expect(attachment.reserved(key)).toEqual({ port: door.port });
        await attachment.prepare(key);
        expect(attached).toEqual([socketOf(door)]);
        expect(attachment.prepare("web")).toBeUndefined();
        expect(await attachment.handle(callOf("browser_snapshot"), router)).toBeUndefined();

        const closed = await attachment.handle(callOf("browser_close"), router);
        expect(said(closed)).toContain("the app keeps running");
        expect(router.ended).toEqual([key]);
        expect(attachment.owner()).toBeUndefined();
        // With nothing attached, browser_close is the browser's own again.
        expect(await attachment.handle(callOf("browser_close"), router)).toBeUndefined();
        expect(said(await attachment.handle(callOf("browser_disconnect"), router))).toContain("No app is connected");
    });

    it("leaves nothing attached when the backend cannot attach, and refuses the sandbox's own browsers before probing", async () => {
        const { attachment } = attachmentWith();
        const failing = fakeRouter("### Error\nbrowserType.connectOverCDP: Target page, context or browser has been closed");
        const door = await appDoor();
        const answer = await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), failing);
        expect(ResultSchema.parse(answer?.result).isError).toBe(true);
        expect(said(answer)).toMatch(/^Could not attach to Electron 45\.5\.0 at 127\.0\.0\.1:\d+: ### Error\nbrowserType\.connectOverCDP/);
        expect(failing.ended).toEqual([`app@127.0.0.1:${String(door.port)}`]);
        expect(attachment.owner()).toBeUndefined();

        const { attachment: guarded } = attachmentWith({ commandsOf: async () => ["chrome --remote-debugging-port=41234", "node /x/node_modules/@playwright/mcp/cli.js"] });
        const router = fakeRouter();
        expect(said(await guarded.handle(callOf("browser_connect", { endpoint: "41234" }), router))).toContain("127.0.0.1:41234: it is one of this sandbox's own agent browsers");
        expect(router.lines).toEqual([]);
        const { attachment: unscannable } = attachmentWith({ commandsOf: () => Promise.reject(new Error("EACCES /proc")) });
        expect(said(await unscannable.handle(callOf("browser_connect", { endpoint: "41234" }), router))).toContain("could not tell what listens there (EACCES /proc)");
    });

    it("tells the session view whose `web` calls drive an app, until it detaches or the turn's router closes", async () => {
        const { attachment } = attachmentWith({ conversationId: "conversation-app" });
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
    const tell = (next: ScreenBrowserAccess): void => {
        for (const listener of listeners) {
            listener(next);
        }
    };
    const gate = {
        profilesDir: PROFILES,
        marker: "An agent of test-sandbox is using this page",
        sites: {
            get: async () => access,
            watch: (listener: (next: ScreenBrowserAccess) => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        startFilter: async (options: SiteFilterOptions) => {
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
    return { gate, listeners, tell, started, pending, counts };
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

    it.each([
        ["with no gate", undefined, "cannot ask which sites the owner lets agents use"],
        ["with no site allowed", screenGate({ paused: false, sites: [] }), "Only the owner can allow sites"],
        ["with agents paused", screenGate({ ...allowing("github.com"), paused: true }), "The owner has paused agents"],
        ["with a filter that cannot start", screenGate(allowing("github.com"), "socket hang up"), "did not answer on its DevTools socket (socket hang up)"],
    ])("is refused %s, and nothing keeps watching the owner's list", async (_when, screen, why) => {
        const router = fakeRouter();
        const { attachment } = attachmentWith({ commandsOf: async () => ON_SCREEN, screenBrowser: screen?.gate });
        const answer = await attachment.handle(callOf("browser_connect", { endpoint: String((await appDoor()).port) }), router);
        expect(ResultSchema.parse(answer?.result).isError).toBe(true);
        expect(said(answer)).toContain(why);
        expect(router.lines).toEqual([]);
        expect(attachment.owner()).toBeUndefined();
        expect(screen?.started ?? []).toEqual([]);
        expect(screen?.listeners.size ?? 0).toBe(0);
    });

    it("hears the owner pause agents while the filter is still starting", async () => {
        const screen = screenGate(allowing("github.com"));
        const { startFilter } = screen.gate;
        const pausing: ScreenBrowserGate = {
            ...screen.gate,
            startFilter: async (options) => {
                screen.tell({ ...allowing("github.com"), paused: true });
                return startFilter(options);
            },
        };
        const { attachment } = attachmentWith({ commandsOf: async () => ON_SCREEN, screenBrowser: pausing });
        await attachment.handle(callOf("browser_connect", { endpoint: String((await appDoor()).port) }), fakeRouter());
        expect(screen.started[0]?.policy()).toEqual({ paused: true, sites: ["github.com"] });
    });

    it("is driven through the filter on the owner's sites, follows their list, tells the agent what was taken away, and stops the filter on detach", async () => {
        const door = await appDoor();
        const key = `app@127.0.0.1:${String(door.port)}`;
        const screen = screenGate(allowing("github.com", "docs.rs"));
        const { attachment, attached } = attachmentWith({ commandsOf: async () => ON_SCREEN, screenBrowser: screen.gate });
        const router = fakeRouter();

        const connected = said(await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), router));
        expect(connected).toContain("for the sites they let agents use: github.com, docs.rs");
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
        screen.tell({ ...allowing("github.com"), paused: true });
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
        const { attachment, attached } = attachmentWith({ commandsOf: async () => ["electron /app --remote-debugging-port=9222"], screenBrowser: screen.gate });
        await attachment.handle(callOf("browser_connect", { endpoint: String(door.port) }), fakeRouter());
        await attachment.prepare(`app@127.0.0.1:${String(door.port)}`);
        expect(attached).toEqual([socketOf(door)]);
        expect(screen.started).toEqual([]);
    });
});
