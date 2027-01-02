import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import { createTurnMounts, type TurnLease } from "../../agent/tools/turn-mounts.js";
import type { BrowserRouterFactory, RouterManifest } from "./browser-router.js";
import { browserServersOf, browserToolSchemas, launchedBrowserSpec, prepareAttachedApp, prepareBrowserOwner, WEBMCP_LAUNCH_ARG, writeBrowserConfig } from "./browser-tools.js";
import { SOFTWARE_GL_ARGS, SOFTWARE_WEBGPU_ARGS } from "../sessions/rendering/software-rendering.js";
import { WEBRTC_NO_LEAK_ARG } from "../sessions/stealth.js";
import { CAST_SCREEN_HEIGHT, CAST_SCREEN_WIDTH, type Display, releaseDisplay } from "../cast/display.js";
import { ownDisplays } from "../cast/own-displays.testing.js";
import { browserFingerprint } from "../sessions/fingerprint.js";
import { acquireProfileLock, markConnected, releaseProfileLock } from "../sessions/session-store.js";

const DISPLAY: Display = { name: ":99", width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT };

const tempRoot = (): string => mkdtempSync(join(tmpdir(), "browser-tools-"));
// Records the manifest each mounted router was opened with. Never dialled: these tests only check what a turn
// declares, and declaring is the half that costs nothing.
const opened: RouterManifest[] = [];
const closed: string[] = [];
const routers: BrowserRouterFactory = (manifest) => {
    opened.push(manifest);
    const id = `router-${opened.length}`;
    return { handle: async () => undefined, close: () => closed.push(id), live: () => [] };
};
const mounts = createTurnMounts({ baseUrl: () => "http://127.0.0.1:1/mcp" });
// A turn's own lease each time, unless a test means one it releases itself.
const BRIDGE = (lease: TurnLease = mounts.lease()) => ({ routers, lease });
const browser = (id: string, over: Record<string, string> = {}): Capability => ({ id, kind: "browser", config: { platform: "reddit", ...over } });
const reddit = browser("reddit");

const ConfigSchema = z.object({
    browser: z.object({
        launchOptions: z.object({ args: z.array(z.string()), proxy: z.object({ server: z.string() }).optional() }),
        contextOptions: z.looseObject({}),
    }),
});
const configAt = (path: string) => ConfigSchema.parse(JSON.parse(readFileSync(path, "utf8"))).browser;

ownDisplays();

// The prepare tests start real X servers (detached, so they would outlive this process); none spawns a backend to hold one.
afterAll(() => {
    releaseDisplay("web");
    releaseDisplay("reddit-work");
});

const machine = requires((await browserServersOf([], tempRoot(), BRIDGE())).servers.length > 0 && existsSync("/usr/bin/Xvfb"), "Xvfb and Playwright's Chromium", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

describe("the config a browser is launched with", () => {
    // It carries the exit's proxy: 0600 in a 0700 directory, and one of its own for a port that is given out again.
    test("is a private file, never one that is already there", async () => {
        const device = await browserFingerprint(tempRoot(), "reddit");
        const first = await writeBrowserConfig("recycled", 41_237, device);
        const second = await writeBrowserConfig("recycled", 41_237, device);
        expect(second).not.toBe(first);
        expect([statSync(dirname(first)).mode & 0o777, statSync(first).mode & 0o777, statSync(second).mode & 0o777]).toEqual([0o700, 0o600, 0o600]);
    });

    // The two travel together: a proxy abroad beside the sandbox's own clock is a contradiction a site can read.
    test("carries an exit's proxy with that place's clock and languages, and neither for a browser with no exit or identity", async () => {
        const place = { locale: "de-DE", timezoneId: "Europe/Berlin", languages: ["de-DE", "de", "en"] };
        const root = tempRoot();
        const bound = configAt(
            await writeBrowserConfig("bound", 41_239, await browserFingerprint(root, "reddit", place), DISPLAY, { exitId: "berlin", proxy: "socks5://127.0.0.1:19042", country: "DE", place }),
        );
        expect(bound.launchOptions.proxy?.server).toBe("socks5://127.0.0.1:19042");
        expect(bound.launchOptions.args).toContain(WEBRTC_NO_LEAK_ARG);
        // Playwright derives Accept-Language from locale alone; without the header it would disagree with the init script.
        expect(bound.contextOptions).toMatchObject({ timezoneId: "Europe/Berlin", locale: "de-DE", extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9,en;q=0.8" } });

        const device = await browserFingerprint(root, "reddit");
        const unbound = configAt(await writeBrowserConfig("unbound", 41_240, device));
        expect(unbound.launchOptions.proxy).toBeUndefined();
        expect(unbound.launchOptions.args).not.toContain(WEBRTC_NO_LEAK_ARG);
        expect(unbound.contextOptions).toMatchObject({ timezoneId: device.timezoneId, locale: device.locale });

        // The credential-free browser has no identity to seed a clock or a language from; headed, its window is the viewport.
        expect(configAt(await writeBrowserConfig("plain", 41_243, undefined, DISPLAY)).contextOptions).toEqual({ viewport: null });
    });

    // Left to itself Chromium opens a window at half of a cast screen, which is as large as any viewer may ask for.
    test("sizes a headed window once, at the default size, and none without a display", async () => {
        const sizes = async (display?: Display): Promise<string[]> =>
            configAt(await writeBrowserConfig("window", 41_241, undefined, display)).launchOptions.args.filter((arg) => arg.startsWith("--window-size"));
        expect([await sizes(DISPLAY), await sizes()]).toEqual([["--window-size=1280,880"], []]);
    });
});

// INTENTIC_BLOOD_MCP_BIN swaps the program and nothing else: the native server takes the flags @playwright/mcp does.
test("INTENTIC_BLOOD_MCP_BIN runs a native server with the same arguments, and unset leaves Node in place", async () => {
    const saved = process.env["INTENTIC_BLOOD_MCP_BIN"];
    const runtime = { cli: "cli.js", executablePath: "/ms/chrome" };
    const specs = () =>
        [
            launchedBrowserSpec(runtime, { configPath: "/tmp/cfg.json", outputDir: "/out", display: DISPLAY }, ["--user-data-dir", "/profile", "--init-script", "/stealth.js"]),
            launchedBrowserSpec(runtime, { configPath: "/tmp/cfg.json", outputDir: "/out", display: DISPLAY }, ["--isolated"]),
            launchedBrowserSpec(runtime, { configPath: "/tmp/cfg.json", outputDir: "/out", display: undefined }, ["--isolated"]),
        ].map(({ command, args }) => ({ command, args }));
    try {
        delete process.env["INTENTIC_BLOOD_MCP_BIN"];
        const node = specs();
        process.env["INTENTIC_BLOOD_MCP_BIN"] = "";
        expect(specs()).toEqual(node);
        process.env["INTENTIC_BLOOD_MCP_BIN"] = "/opt/blood-cdp-mcp";
        const native = specs();
        expect(node.map(({ command }) => command)).toEqual(node.map(() => process.execPath));
        expect(native.map(({ command }) => command)).toEqual(node.map(() => "/opt/blood-cdp-mcp"));
        expect(native.map(({ args }) => args)).toEqual(node.map(({ args }) => args.slice(2)));
        if (machine.runs) {
            const attached = await prepareAttachedApp(tempRoot(), "ws://127.0.0.1:9222/devtools/browser/x");
            expect(attached).toMatchObject({ command: "/opt/blood-cdp-mcp" });
            expect("args" in attached && attached.args[0]).toBe("--config");
        }
    } finally {
        if (saved === undefined) {
            delete process.env["INTENTIC_BLOOD_MCP_BIN"];
        } else {
            process.env["INTENTIC_BLOOD_MCP_BIN"] = saved;
        }
    }
});

// The list is cached by what gave it: a daemon given the native server must not serve the one @playwright/mcp left.
test.skipIf(!machine.runs)(machine.title("the tool list of the native server is its own"), async () => {
    const bin = process.env["INTENTIC_BLOOD_MCP_BIN"];
    const dir = tempRoot();
    const stub = join(dir, "server");
    writeFileSync(
        stub,
        `#!${process.execPath}\nrequire("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "tools/list"
        ? { tools: [{ name: "browser_native", inputSchema: { type: "object" } }] }
        : { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } } }));
});\n`,
        { mode: 0o755 },
    );
    try {
        process.env["INTENTIC_BLOOD_MCP_BIN"] = stub;
        expect((await browserToolSchemas()).map(({ name }) => name)).toEqual(["browser_native"]);
    } finally {
        if (bin === undefined) {
            delete process.env["INTENTIC_BLOOD_MCP_BIN"];
        } else {
            process.env["INTENTIC_BLOOD_MCP_BIN"] = bin;
        }
    }
});

// A `--gpus` sandbox's environment points loaders at the host's GPU, and an inherited DISPLAY at an X server that is not
// there; no browser here may take either.
test("a browser server is spawned without the environment that selects a GPU or another's display", () => {
    const saved = { ...process.env };
    Object.assign(process.env, { LD_LIBRARY_PATH: "/usr/lib/wsl/lib", GALLIUM_DRIVER: "d3d12", VK_ICD_FILENAMES: "/usr/share/vulkan/icd.d/nvidia.json", DISPLAY: ":7" });
    try {
        const spec = (display: Display | undefined) =>
            launchedBrowserSpec({ cli: "cli.js", executablePath: "/ms/chrome" }, { configPath: "/tmp/cfg.json", outputDir: "/out", display }, ["--isolated"]);
        const [headed, headless] = [spec(DISPLAY), spec(undefined)];
        for (const { env } of [headed, headless]) {
            expect([env["LD_LIBRARY_PATH"], env["GALLIUM_DRIVER"], env["VK_ICD_FILENAMES"]]).toEqual([undefined, undefined, undefined]);
        }
        expect([headed, headless].map(({ env, args }) => [env["DISPLAY"], args.includes("--headless")])).toEqual([[":99", false], [undefined, true]]);
    } finally {
        process.env = saved;
    }
});

describe.skipIf(!machine.runs)(machine.title("what a turn mounts"), () => {
    test("is one router in the daemon, reached at the MCP door on the turn's lease, and released with it", async () => {
        const lease = mounts.lease("conversation-1");
        const { servers } = await browserServersOf([reddit], tempRoot(), BRIDGE(lease), true, "conversation-1");
        const routerId = `router-${opened.length}`;
        expect(servers).toHaveLength(1);
        expect(servers[0]).toMatchObject({ name: "browser", url: "http://127.0.0.1:1/mcp/browser", timeoutMs: 300_000 });
        const token = servers[0]?.token;
        expect(mounts.resolve(token, "browser")).toMatchObject({ target: { kind: "browser" }, conversationId: "conversation-1" });
        // The backends a router spawns carry the turn's stamp, so the process scan charges them to the conversation.
        expect(opened.at(-1)?.backendEnv).toMatchObject({ INTENTIC_TURN_OWNER: "conversation-1" });
        lease.release();
        lease.release();
        expect(closed.filter((id) => id === routerId)).toHaveLength(1);
        // A turn's own bearer goes with its lease (turn-mounts.ts): after the release it names nothing at all.
        expect(mounts.resolve(token, "browser")).toEqual({ refused: "unknown" });
    });

    // What dead daemons left is browser-scratch's own test; here only that a turn clears this daemon's expired configs.
    test("clears the configs whose browsers are long gone", async () => {
        const [expired, inUse] = [await writeBrowserConfig("expired", 41_238, undefined), await writeBrowserConfig("in-use", 41_239, undefined)];
        const stale = new Date(Date.now() - 7 * 3_600_000);
        utimesSync(expired, stale, stale);
        await browserServersOf([], tempRoot(), BRIDGE());
        expect([expired, inUse].map(existsSync)).toEqual([false, true]);
    });

    const main: Capability = { id: "main", kind: "identity", config: { email: "studio@gmail.com", openAccounts: "off" } };
    test.each<[string, Capability[], boolean, { readonly [Key in keyof RouterManifest]?: RouterManifest[Key] | undefined }]>([
        ["nobody's account: the credential-free browser alone", [], true, { accounts: { web: "web" }, soleOwner: "web", defaultOwner: "web" }],
        ["an account nobody has signed in to yet, beside it", [reddit], true, { accounts: { reddit: "reddit", web: "web" }, defaultOwner: "web", appAttach: true }],
        ["two accounts of one site, each on its own", [browser("one"), browser("two")], true, { accounts: { one: "one", two: "two", web: "web" }, defaultOwner: "web" }],
        ["an identity and an account born from it, one browser", [main, browser("born", { identity: "main" })], true, { accounts: { main: "main", born: "main", web: "web" } }],
        ["signed-in accounts alone, with no default", [reddit], false, { accounts: { reddit: "reddit" }, defaultOwner: undefined, soleOwner: undefined, appAttach: undefined }],
    ])("%s", async (_case, capabilities, anonymous, manifest) => {
        const { ports, passkeys } = await browserServersOf(capabilities, tempRoot(), BRIDGE(), anonymous);
        const { accounts, owners, soleOwner, defaultOwner, appAttach } = opened.at(-1)!;
        expect({ accounts, soleOwner, defaultOwner, appAttach }).toMatchObject(manifest);
        // One reserved port per profile owner and nothing else: no argv here could spawn a browser unasked.
        const profiles = [...new Set(Object.values(accounts))].toSorted();
        expect(Object.keys(owners).toSorted()).toEqual(profiles);
        expect(Object.values(owners).map((owner) => Object.keys(owner))).toEqual(profiles.map(() => ["port"]));
        expect(new Set(Object.values(ports)).size).toBe(profiles.length);
        // A software security key each, armed from the first page: a sign-up is when an account enrolls its key.
        expect(new Set(Object.values(passkeys)).size).toBe(profiles.filter((owner) => owner !== "web").length);
    });

    test("leaves out an account whose profile a login window holds, and nothing at all without any browser", async () => {
        const root = tempRoot();
        await markConnected(root, "reddit");
        expect(acquireProfileLock("reddit")).toBe(true);
        try {
            expect((await browserServersOf([reddit], root, BRIDGE())).accounts).toEqual({});
            expect(opened.at(-1)).toMatchObject({ soleOwner: "web", accounts: { web: "web" } });
            // A call that already names it is refused rather than racing the owner for the profile.
            expect(await prepareBrowserOwner([reddit], root, "reddit", 41_998)).toEqual({ refusal: expect.stringContaining("login window") });
        } finally {
            releaseProfileLock("reddit");
        }
        expect(await browserServersOf([], root, BRIDGE(), false)).toEqual({ servers: [], accounts: {}, ports: {}, passkeys: {} });
    });
});

// The other half: what a call pays for once it names an owner.
describe.skipIf(!machine.runs)(machine.title("the browser an owner's first call starts"), () => {
    const prepared = async (capabilities: Capability[], root: string, owner: string, port: number) => {
        const spec = await prepareBrowserOwner(capabilities, root, owner, port);
        if ("refusal" in spec) {
            throw new Error(`expected a spawn spec, got a refusal: ${spec.refusal}`);
        }
        const after = (flag: string): string | undefined => (spec.args.includes(flag) ? spec.args[spec.args.indexOf(flag) + 1] : undefined);
        return { env: spec.env, after, launchArgs: configAt(after("--config") ?? "").launchOptions.args };
    };

    test("is a signed-in account's own profile, disguised, with none of the surfaces desktop Chrome does not offer", async () => {
        const root = tempRoot();
        await markConnected(root, "reddit-work");
        const { after, launchArgs } = await prepared([browser("reddit-work")], root, "reddit-work", 41_999);
        expect(after("--user-data-dir")).toBe(join(root, ".intentic", "local", "browser", "reddit-work"));
        expect(after("--init-script")).toEqual(expect.any(String));
        expect(launchArgs).toContain("--remote-debugging-port=41999");
        expect(launchArgs).toEqual(expect.arrayContaining([...SOFTWARE_GL_ARGS]));
        expect(launchArgs).not.toContain(WEBMCP_LAUNCH_ARG);
        expect(launchArgs).not.toContain(SOFTWARE_WEBGPU_ARGS[0]);
    });

    // Where an agent exercises the WebMCP tools and the WebGPU path of what it builds; in memory, so two turns can have one.
    test("is the credential-free one with no profile and no disguise, with WebMCP and software WebGPU on", async () => {
        const { after, launchArgs, env } = await prepared([], tempRoot(), "web", 41_997);
        expect([after("--user-data-dir"), after("--init-script")]).toEqual([undefined, undefined]);
        expect(launchArgs).toEqual(expect.arrayContaining([WEBMCP_LAUNCH_ARG, ...SOFTWARE_GL_ARGS, ...SOFTWARE_WEBGPU_ARGS]));
        // Vulkan can open Chromium's own SwiftShader driver and nothing else.
        expect(env["VK_DRIVER_FILES"]).toMatch(/vk_swiftshader_icd\.json$/);
    });
});
