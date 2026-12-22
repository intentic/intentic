import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import { createTurnMounts, type TurnLease } from "../../agent/tools/turn-mounts.js";
import type { BrowserRouterFactory, RouterManifest } from "./browser-router.js";
import {
    ACTION_TIMEOUT_MS,
    BROWSER_CAPS,
    browserServerSpec,
    browserServersOf,
    isolatedBrowserSpec,
    NAVIGATION_TIMEOUT_MS,
    prepareBrowserOwner,
    WEBMCP_LAUNCH_ARG,
    writeBrowserConfig,
} from "./browser-tools.js";
import { SOFTWARE_GL_ARGS, SOFTWARE_WEBGPU_ARGS } from "../sessions/rendering/software-rendering.js";
import {
    CAST_SCREEN_HEIGHT,
    CAST_SCREEN_WIDTH,
    chromiumWindowArgs,
    type Display,
    DISPLAY_HEIGHT,
    DISPLAY_WIDTH,
    releaseDisplay,
} from "../cast/display.js";
import { browserOutputDir } from "../cast/browser-artifacts.js";
import { browserFingerprint } from "../sessions/fingerprint.js";
import { acquireProfileLock, markConnected, releaseProfileLock } from "../sessions/session-store.js";

// Window size travels with the display: the page is exactly the window's content area, no viewport emulation.
const DISPLAY: Display = { name: ":99", width: DISPLAY_WIDTH, height: DISPLAY_HEIGHT };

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
const named = (servers: readonly AgentTool[]): string[] => servers.map((server) => server.name);
const serverNamed = (servers: readonly AgentTool[], name: string): AgentTool | undefined => servers.find((entry) => entry.name === name);
const reddit: Capability = { id: "reddit", kind: "browser", config: { platform: "reddit" } };

// Any owner works: these tests check wiring, not device values.
const anyDevice = async (): Promise<Awaited<ReturnType<typeof browserFingerprint>>> => browserFingerprint(tempRoot(), "reddit");

// The prepare tests start real X servers (detached, so they would outlive this process); none spawns a backend to hold one.
afterAll(() => {
    releaseDisplay("web");
    releaseDisplay("reddit-work");
});

// CI images may lack Chromium; shape assertions stay version-independent regardless.
const chromiumInstalled = async (): Promise<boolean> => (await browserServersOf([], tempRoot(), BRIDGE())).servers.length > 0;

test("browser MCP configs live in a private directory, each one written exclusively", async () => {
    const server = `permissions-${process.hrtime.bigint()}`;
    const path = await writeBrowserConfig(server, 41_237, await anyDevice());
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
});

// Proxy and clock must travel together in one config file; the pairing itself is enforced upstream (fingerprint derived
// from the exit's place).
test("an exit-bound config carries the proxy and the matching clock", async () => {
    const server = `bound-${process.hrtime.bigint()}`;
    const berlin = { locale: "de-DE", timezoneId: "Europe/Berlin", languages: ["de-DE", "de", "en"] };
    const device = await browserFingerprint(tempRoot(), "reddit", berlin);
    const path = await writeBrowserConfig(server, 41_239, device, DISPLAY, {
        exitId: "berlin",
        proxy: "socks5://127.0.0.1:19042",
        country: "DE",
        place: berlin,
    });
    const config = JSON.parse(readFileSync(path, "utf8")) as {
        browser: {
            launchOptions: { proxy?: { server: string } };
            contextOptions: { locale: string; timezoneId: string; extraHTTPHeaders: Record<string, string> };
        };
    };
    expect(config.browser.launchOptions.proxy?.server).toBe("socks5://127.0.0.1:19042");
    expect(config.browser.contextOptions.timezoneId).toBe("Europe/Berlin");
    expect(config.browser.contextOptions.locale).toBe("de-DE");
    // Playwright derives Accept-Language from locale alone; without this it would disagree with the init script.
    expect(config.browser.contextOptions.extraHTTPHeaders["Accept-Language"]).toBe("de-DE,de;q=0.9,en;q=0.8");
});

// viewport: null plus a sized window make click coordinates and the picture one space; --window-position=0,0 pins it
// since Xvfb has no window manager.
test("a headed config sizes the WINDOW and turns viewport emulation off", async () => {
    const server = `windowed-${process.hrtime.bigint()}`;
    const path = await writeBrowserConfig(server, 41_241, await anyDevice(), DISPLAY);
    const config = JSON.parse(readFileSync(path, "utf8")) as {
        browser: { launchOptions: { args: string[] }; contextOptions: { viewport?: unknown } };
    };
    // Placed by display.ts's rule (the screen's bottom-right corner), not at the origin: see region.ts.
    for (const arg of chromiumWindowArgs(DISPLAY)) {
        expect(config.browser.launchOptions.args).toContain(arg);
    }
    expect(config.browser.contextOptions.viewport).toBeNull();
});

// Left to itself Chromium opens a window at half of a cast screen, which is as large as any viewer may ask for.
test("an agent's window on a cast screen opens at the default size, once", async () => {
    const path = await writeBrowserConfig(`cast-${process.hrtime.bigint()}`, 41_243, await anyDevice(), {
        name: ":131",
        width: CAST_SCREEN_WIDTH,
        height: CAST_SCREEN_HEIGHT,
    });
    const config = JSON.parse(readFileSync(path, "utf8")) as { browser: { launchOptions: { args: string[] } } };
    expect(config.browser.launchOptions.args.filter((arg) => arg.startsWith("--window-size"))).toEqual(["--window-size=1280,880"]);
});

// Headless has no window to size: --window-size would be meaningless, and viewport: null just leaves Chromium's
// default.
test("a headless config sizes no window and leaves the viewport alone", async () => {
    const server = `headless-${process.hrtime.bigint()}`;
    const path = await writeBrowserConfig(server, 41_242, await anyDevice());
    const config = JSON.parse(readFileSync(path, "utf8")) as {
        browser: { launchOptions: { args: string[] }; contextOptions: { viewport?: unknown } };
    };
    expect(config.browser.launchOptions.args.some((arg) => arg.startsWith("--window-size"))).toBe(false);
    expect(config.browser.contextOptions.viewport).toBeUndefined();
});

// No proxy key at all when unbound, not an empty one; presence alone would mean something was routed.
test("an unbound config carries no proxy, and still carries the sandbox's clock", async () => {
    const server = `unbound-${process.hrtime.bigint()}`;
    const device = await anyDevice();
    const path = await writeBrowserConfig(server, 41_240, device);
    const config = JSON.parse(readFileSync(path, "utf8")) as {
        browser: { launchOptions: Record<string, unknown>; contextOptions: { locale: string; timezoneId: string } };
    };
    expect(config.browser.launchOptions["proxy"]).toBeUndefined();
    expect(config.browser.contextOptions.locale).toBe(device.locale);
    expect(config.browser.contextOptions.timezoneId).toBe(device.timezoneId);
});

// The credential-free browser carries no identity: no seeded clock or language, the sandbox's own.
test("a config with no fingerprint sets no clock, language or Accept-Language", async () => {
    const path = await writeBrowserConfig(`plain-${process.hrtime.bigint()}`, 41_243, undefined, DISPLAY);
    const config = JSON.parse(readFileSync(path, "utf8")) as { browser: { contextOptions: Record<string, unknown> } };
    expect(config.browser.contextOptions).toEqual({ viewport: null });
});

// Software-rendered game frames take seconds: upstream's 5s action timeout failed screenshots and clicks on them.
test("every config renders in software and waits long enough for a software-rendered frame", async () => {
    const path = await writeBrowserConfig(`software-${process.hrtime.bigint()}`, 41_244, await anyDevice(), DISPLAY);
    const config = JSON.parse(readFileSync(path, "utf8")) as {
        browser: { launchOptions: { args: string[] } };
        timeouts: { action: number; navigation: number; settle: number };
    };
    expect(config.browser.launchOptions.args).toEqual(expect.arrayContaining([...SOFTWARE_GL_ARGS]));
    expect(config.browser.launchOptions.args).toContain("--use-angle=swiftshader");
    // WebGL alone is SwiftShader's: composited there too, each frame of any page would cost the whole window.
    expect(config.browser.launchOptions.args).toContain("--disable-gpu-compositing");
    expect(config.timeouts).toEqual({ settle: 350, action: ACTION_TIMEOUT_MS, navigation: NAVIGATION_TIMEOUT_MS });
    expect(ACTION_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
});

// A reissued port must get its own config file rather than colliding with the old one still on disk (owner+port
// naming).
test("a recycled port writes its own config instead of colliding with the old one", async () => {
    const server = `recycled-${process.hrtime.bigint()}`;
    const device = await anyDevice();
    const first = await writeBrowserConfig(server, 41_237, device);
    const second = await writeBrowserConfig(server, 41_237, device);
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(true);
    expect(statSync(second).mode & 0o777).toBe(0o600);
});

// What dead daemons left is browser-scratch's own test; here only that a turn clears this daemon's expired configs.
test("a turn clears the configs whose browsers are long gone, and writes none of its own", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const device = await anyDevice();
    const [expired, inUse] = [await writeBrowserConfig("expired", 41_238, device), await writeBrowserConfig("in-use", 41_239, device)];
    const stale = new Date(Date.now() - 7 * 3_600_000);
    utimesSync(expired, stale, stale);

    const { servers } = await browserServersOf([], tempRoot(), BRIDGE());

    expect([expired, inUse].map(existsSync)).toEqual([false, true]);
    // A turn writes no file at all now: its router lives in the daemon, and the browser config is written when a call
    // arrives, by prepareBrowserOwner.
    expect(serverNamed(servers, "browser")).toMatchObject({ name: "browser", url: "http://127.0.0.1:1/mcp/browser" });
});

test("the mount is one router in the daemon, reached at the MCP door under its name on the turn's lease, and released with it", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const before = opened.length;
    const lease = mounts.lease("conversation-1");
    const tools = await browserServersOf([reddit], tempRoot(), BRIDGE(lease), true, "conversation-1");
    expect(named(tools.servers)).toEqual(["browser"]);
    const routed = serverNamed(tools.servers, "browser");
    expect(routed?.url).toBe("http://127.0.0.1:1/mcp/browser");
    expect(mounts.resolve(routed?.token, "browser")).toMatchObject({ target: { kind: "browser" }, conversationId: "conversation-1" });
    // A page can take minutes; the bound rides with the server so every runtime can apply it.
    expect(routed?.timeoutMs).toBe(300_000);
    // The backends a router spawns carry the turn's stamp, so the process scan charges them to the conversation.
    expect(opened.slice(before).map((manifest) => manifest.backendEnv)).toMatchObject([{ INTENTIC_TURN_OWNER: "conversation-1" }]);
    // The credential-free browser is the owner a call naming no `account` reaches, beside the signed-in one.
    expect(opened[before]).toMatchObject({ defaultOwner: "web", appAttach: true, accounts: { reddit: "reddit", web: "web" } });
    expect(opened[before]).not.toHaveProperty("soleOwner");
    lease.release();
    lease.release();
    expect(closed.at(-1)).toBe(`router-${before + 1}`);
    // A turn's own bearer goes with its lease (turn-mounts.ts): after the release it names nothing at all.
    expect(mounts.resolve(routed?.token, "browser")).toEqual({ refused: "unknown" });
});

test("with no signed-in account the one server is the credential-free browser alone, so its calls take no account", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const before = opened.length;
    await browserServersOf([], tempRoot(), BRIDGE());
    expect(opened[before]).toMatchObject({ soleOwner: "web", defaultOwner: "web", accounts: { web: "web" } });
});

test("a turn without the credential-free browser mounts the signed-in accounts alone, with no default", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const before = opened.length;
    const root = tempRoot();
    await markConnected(root, "reddit");
    const tools = await browserServersOf([reddit], root, BRIDGE(), false);
    expect(named(tools.servers)).toEqual(["browser"]);
    expect(opened[before]?.accounts).toEqual({ reddit: "reddit" });
    expect(opened[before]).not.toHaveProperty("defaultOwner");
    expect(opened[before]).not.toHaveProperty("appAttach");
    expect(await browserServersOf([], root, BRIDGE(), false)).toEqual({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});

test("browserServerSpec is a HEADED stdio server bound to the profile + stealth + display", () => {
    const spec = browserServerSpec(
        "cli.js",
        "/ms/chrome",
        `${WORKSPACE_ROOT}/${STATE_DIR}/local/browser/reddit`,
        `${WORKSPACE_ROOT}/${STATE_DIR}/local/browser/stealth.js`,
        DISPLAY,
        "/tmp/cfg.json",
        browserOutputDir(WORKSPACE_ROOT),
    ) as {
        type: string;
        command: string;
        args: string[];
        env: Record<string, string>;
    };
    expect(spec.type).toBe("stdio");
    expect(spec.args).toContain("chromium");
    expect(spec.args).toContain("--user-data-dir");
    expect(spec.args).toContain("/work/.intentic/local/browser/reddit");
    expect(spec.args).toContain("--init-script");
    expect(spec.args).toContain("/work/.intentic/local/browser/stealth.js");
    expect(spec.args).toContain("--no-sandbox");
    // The config file carries --remote-debugging-port; that's what makes the browser watchable.
    expect(spec.args).toContain("--config");
    expect(spec.args).toContain("/tmp/cfg.json");
    // Headed, not the fingerprinted headless shell, rendering to the display this browser was given.
    expect(spec.args).not.toContain("--headless");
    expect(spec.env["DISPLAY"]).toBe(":99");
    // Its auto-named files go where the credential-free browser's do, never `.playwright-mcp/` in the main tree.
    expect(spec.args.slice(spec.args.indexOf("--output-dir"), spec.args.indexOf("--output-dir") + 2)).toEqual(["--output-dir", browserOutputDir(WORKSPACE_ROOT)]);
});

// Bounds a single tool call: browser_evaluate awaits an in-page promise that Playwright never times out on its own.
// Per-server, not MCP_TOOL_TIMEOUT, since the same process also serves tools that wait on a person.
test("every browser server bounds a single tool call", () => {
    const specs = [
        browserServerSpec("cli.js", "/ms/chrome", "/profile", "/stealth.js", DISPLAY, "/tmp/cfg.json", "/out"),
        isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", DISPLAY, "/tmp/cfg.json"),
    ] as { timeout?: number }[];
    for (const spec of specs) {
        expect(spec.timeout).toBeGreaterThanOrEqual(180_000); // a game booting on SwiftShader took up to 180s
        expect(spec.timeout).toBeLessThanOrEqual(300_000); // still ends a wedged call within a turn
    }
});

// The coordinate tools are what reach a canvas, a map or a game; every browser, signed in or not, headed or not, has them.
test("every browser server runs with the vision capability", () => {
    // SAFETY: both builders return a stdio server config, whose argv is `args`.
    const specs = [
        browserServerSpec("cli.js", "/ms/chrome", "/profile", "/stealth.js", DISPLAY, "/tmp/cfg.json", "/out"),
        isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", DISPLAY, "/tmp/cfg.json"),
        isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", undefined, "/tmp/cfg.json"),
    ] as { args: string[] }[];
    for (const { args } of specs) {
        expect(args.slice(args.indexOf("--caps"), args.indexOf("--caps") + 2)).toEqual(["--caps", BROWSER_CAPS.join(",")]);
    }
    expect(BROWSER_CAPS).toContain("vision");
});

// Node reads its own options before the script and hands @playwright/mcp what follows it.
test("every browser server's Node collects before it holds much more than it keeps", () => {
    for (const spec of [
        browserServerSpec("cli.js", "/ms/chrome", "/profile", "/stealth.js", DISPLAY, "/tmp/cfg.json", "/out"),
        isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", DISPLAY, "/tmp/cfg.json"),
    ] as { args: string[] }[]) {
        expect(spec.args.slice(0, 2)).toEqual(["--heap-growing-percent=50", "cli.js"]);
    }
});

// A `--gpus` sandbox's environment points loaders at the host's GPU; no browser here may inherit it.
test("every browser server is spawned without the GPU-selecting environment", () => {
    const saved = { ...process.env };
    Object.assign(process.env, { LD_LIBRARY_PATH: "/usr/lib/wsl/lib", GALLIUM_DRIVER: "d3d12", MESA_D3D12_DEFAULT_ADAPTER_NAME: "NVIDIA", VK_ICD_FILENAMES: "/usr/share/vulkan/icd.d/nvidia.json" });
    try {
        const specs = [
            browserServerSpec("cli.js", "/ms/chrome", "/profile", "/stealth.js", DISPLAY, "/tmp/cfg.json", "/out"),
            isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", DISPLAY, "/tmp/cfg.json"),
            isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", undefined, "/tmp/cfg.json"),
        ] as { env: Record<string, string> }[];
        for (const { env } of specs) {
            expect(env["LD_LIBRARY_PATH"]).toBeUndefined();
            expect(env["GALLIUM_DRIVER"]).toBeUndefined();
            expect(env["MESA_D3D12_DEFAULT_ADAPTER_NAME"]).toBeUndefined();
            // No SwiftShader ICD beside a made-up binary, so no Vulkan driver list at all rather than the host's.
            expect(env["VK_ICD_FILENAMES"]).toBeUndefined();
        }
    } finally {
        process.env = saved;
    }
});

// No identity, so it can exist without login and run two turns at once. Headed when there is a display, and with no
// init script: nothing to disguise, so WebGL reports the SwiftShader it renders on rather than a seeded desktop GPU.
test("isolatedBrowserSpec keeps the profile in memory and disguises nothing", () => {
    const spec = isolatedBrowserSpec(
        "cli.js",
        "/ms/chrome",
        `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/browser`,
        DISPLAY,
        "/tmp/cfg.json",
    ) as { args: string[]; env: Record<string, string> };
    expect(spec.args).toContain("--isolated");
    expect(spec.args).not.toContain("--headless");
    expect(spec.args).not.toContain("--init-script");
    expect(spec.args).toContain("--output-dir");
    expect(spec.args).toContain("/work/.intentic/records/artifacts/browser");
    // In memory: no profile on disk to lock, which is what lets two concurrent turns each have one.
    expect(spec.args).not.toContain("--user-data-dir");
    expect(spec.env["DISPLAY"]).toBe(":99");
});

// No Xvfb until an account is connected; falls back to headless rather than failing to look at a URL.
// DISPLAY is stripped, not merely unset: an inherited value would point Chromium at an X server that isn't there.
test("with no display the credential-free browser falls back to headless rather than vanishing", () => {
    const spec = isolatedBrowserSpec("cli.js", "/ms/chrome", "/out", undefined, "/tmp/cfg.json") as {
        args: string[];
        env: Record<string, string>;
    };
    expect(spec.args).toContain("--headless");
    expect(spec.args).toContain("--isolated");
    expect(spec.env["DISPLAY"]).toBeUndefined();
});

test("a browser is available with no capabilities and no login at all", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    expect(named((await browserServersOf([], tempRoot(), BRIDGE())).servers)).toEqual(["browser"]);
    const github: Capability = { id: "gh", kind: "cli", config: { provider: "github", token: "x" } };
    expect(named((await browserServersOf([github], tempRoot(), BRIDGE())).servers)).toEqual(["browser"]);
});

// A pending account's browser still mounts: only the profile lock gates it now, not the connected marker.
// No Xvfb guard any more: declaring the server starts no display, which is the point.
test("a browser capability mounts the ONE routed server before anyone has logged in", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const { servers, accounts, passkeys } = await browserServersOf([reddit], tempRoot(), BRIDGE());
    expect(named(servers)).toEqual(["browser"]);
    expect(accounts["reddit"]).toBe("reddit");
    // The passkey store is armed from the first page: a sign-up is exactly when the account enrolls its key.
    expect(Object.keys(passkeys)).toContain("reddit");
    // The server pins no schemas into the prompt; discovery is one line in the system append.
    expect(serverNamed(servers, "browser")).not.toHaveProperty("alwaysLoad");
});

test("a login in progress suppresses that account's server (the profile is locked)", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const root = tempRoot();
    await markConnected(root, "reddit");
    expect(acquireProfileLock("reddit")).toBe(true);
    const before = opened.length;
    const { accounts } = await browserServersOf([reddit], root, BRIDGE());
    releaseProfileLock("reddit");
    // The credential-free browser is unaffected: it holds no profile to lock.
    expect(accounts).toEqual({});
    expect(opened[before]).toMatchObject({ soleOwner: "web", accounts: { web: "web" } });
});

// Two accounts of one site are two backends; the manifest that says so costs one port each and nothing else.
test("accounts of the same site each stand behind one server, declared without being built", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const root = tempRoot();
    const work: Capability = { id: "reddit-work", kind: "browser", config: { platform: "reddit" } };
    const personal: Capability = { id: "reddit-personal", kind: "browser", config: { platform: "reddit" } };
    await markConnected(root, "reddit-work");
    await markConnected(root, "reddit-personal");

    const { servers, accounts, passkeys } = await browserServersOf([work, personal], root, BRIDGE());

    // The prompt pays for one server however many accounts stand behind it.
    expect(named(servers)).toEqual(["browser"]);
    expect(accounts).toEqual({ "reddit-work": "reddit-work", "reddit-personal": "reddit-personal" });
    const manifest = opened.at(-1) as RouterManifest & { owners: Record<string, { port: number; command?: string }> };
    expect(manifest.accounts).toEqual({ ...accounts, web: "web" });
    // An owner is a reserved port and nothing else: no argv, so nothing here could spawn a browser without asking.
    expect(manifest.owners["reddit-work"]?.command).toBeUndefined();
    expect(manifest.owners["reddit-work"]?.port).toBeGreaterThan(0);
    expect(manifest.owners["reddit-personal"]?.port).not.toBe(manifest.owners["reddit-work"]?.port);
    // Their software security keys are separate too: one account's second factor is not the other's.
    expect(passkeys["reddit-work"]).not.toBe(passkeys["reddit-personal"]);
});

// The other half: what a call pays for once it names an owner. Needs Xvfb, since a logged-in profile is headed.
test("preparing an owner writes its config and binds its own profile directory", async () => {
    if (!(await chromiumInstalled()) || !existsSync("/usr/bin/Xvfb")) {
        return;
    }
    const root = tempRoot();
    const work: Capability = { id: "reddit-work", kind: "browser", config: { platform: "reddit" } };
    await markConnected(root, "reddit-work");

    const prepared = await prepareBrowserOwner([work], root, "reddit-work", 41_999);

    if ("refusal" in prepared) {
        throw new Error(`expected a spawn spec, got a refusal: ${prepared.refusal}`);
    }
    const args = [...prepared.args];
    expect(args[args.indexOf("--user-data-dir") + 1]).toBe(join(root, ".intentic", "local", "browser", "reddit-work"));
    const config = JSON.parse(readFileSync(args[args.indexOf("--config") + 1] as string, "utf8")) as {
        browser: { launchOptions: { args: string[] } };
    };
    expect(config.browser.launchOptions.args).toContain("--remote-debugging-port=41999");
    // A signed-in profile keeps Chrome's stock surface: a modelContext on every site would set it apart, and so would
    // a WebGPU adapter desktop Linux Chrome does not offer.
    expect(config.browser.launchOptions.args).not.toContain(WEBMCP_LAUNCH_ARG);
    expect(config.browser.launchOptions.args).not.toContain(SOFTWARE_WEBGPU_ARGS[0]);
    expect(config.browser.launchOptions.args).toEqual(expect.arrayContaining([...SOFTWARE_GL_ARGS]));
    // Still disguised: the stealth script rides on every signed-in profile.
    expect(args).toContain("--init-script");
});

// The credential-free browser is where an agent exercises the WebMCP tools, and the WebGPU path, of what it builds.
test("preparing the credential-free browser turns WebMCP and software WebGPU on, and writes no stealth script", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const root = tempRoot();
    const prepared = await prepareBrowserOwner([], root, "web", 41_997);
    if ("refusal" in prepared) {
        throw new Error(`expected a spawn spec, got a refusal: ${prepared.refusal}`);
    }
    const args = [...prepared.args];
    // SAFETY: the spec always carries --config and a path after it, and the file is the JSON writeBrowserConfig wrote.
    const config = JSON.parse(readFileSync(args[args.indexOf("--config") + 1] as string, "utf8")) as {
        browser: { launchOptions: { args: string[] }; contextOptions: Record<string, unknown> };
    };
    expect(config.browser.launchOptions.args).toContain(WEBMCP_LAUNCH_ARG);
    expect(config.browser.launchOptions.args).toEqual(expect.arrayContaining([...SOFTWARE_GL_ARGS, ...SOFTWARE_WEBGPU_ARGS]));
    expect(config.browser.contextOptions["timezoneId"]).toBeUndefined();
    expect(args).not.toContain("--init-script");
    expect(existsSync(join(root, ".intentic", "local", "browser", "web.stealth.js"))).toBe(false);
    // Vulkan can open Chromium's own SwiftShader driver and nothing else.
    expect(prepared.env["VK_DRIVER_FILES"]).toMatch(/vk_swiftshader_icd\.json$/);
});

test("preparing an owner whose profile a login window holds refuses instead of racing it", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const root = tempRoot();
    await markConnected(root, "reddit");
    expect(acquireProfileLock("reddit")).toBe(true);
    const prepared = await prepareBrowserOwner([reddit], root, "reddit", 41_998);
    releaseProfileLock("reddit");
    // SAFETY: a refusal is asserted; anything else fails the toContain below.
    expect((prepared as { refusal: string }).refusal).toContain("login window");
});

// An identity and an account born from it are one backend (the shared profile), addressable by either id.
test("an identity-born account routes to its identity's browser", async () => {
    if (!(await chromiumInstalled())) {
        return;
    }
    const root = tempRoot();
    const main: Capability = { id: "main", kind: "identity", config: { email: "studio@gmail.com", openAccounts: "off" } };
    const born: Capability = { id: "reddit-main", kind: "browser", config: { platform: "reddit", identity: "main" } };

    const { servers, accounts, ports } = await browserServersOf([main, born], root, BRIDGE());
    expect(named(servers)).toEqual(["browser"]);
    expect(accounts).toEqual({ main: "main", "reddit-main": "main" });
    // One profile owner, one debugging port: the observer's map is per owner, not per account.
    expect(Object.keys(ports)).toContain("main");
    expect(ports["reddit-main"]).toBeUndefined();
});

// Without the binary there is nothing to drive, and executablePath() alone never says so.
test("no Chromium on disk means no browser servers at all", async () => {
    if (await chromiumInstalled()) {
        return;
    }
    const root = tempRoot();
    await markConnected(root, "reddit");
    expect(await browserServersOf([reddit], root, BRIDGE())).toEqual({ servers: [], accounts: {}, ports: {}, passkeys: {} });
});
