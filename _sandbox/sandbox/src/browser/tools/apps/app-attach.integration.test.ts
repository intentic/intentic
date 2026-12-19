import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { pollUntil } from "@intentic/base/async";
import { freePort } from "@intentic/base/fs";
import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { displayAnswers, displayOf, ensureDisplay, releaseDisplay } from "../../cast/display.js";
import { type BrowserRouter, createBrowserRouter, type RouterDeps, type RouterManifest } from "../browser-router.js";
import { ANONYMOUS_BROWSER_SERVER, browserToolSchemas, prepareAttachedApp, prepareBrowserOwner } from "../browser-tools.js";

// browser_connect end to end, through the real @playwright/mcp backend: an app started with a DevTools port (Playwright's
// own Chromium stands in for one, started as a plain process the way an agent starts an Electron app from its shell) is
// snapshotted and clicked by ref through the `web` server's tools, and survives browser_disconnect, browser_close and
// the turn's end, each of which ends only the attached backend. The sandbox's own agent browser is refused by what
// launched it. A real Electron app runs the same flow when INTENTIC_TEST_ELECTRON names an Electron binary (the release
// zip from github.com/electron/electron, unpacked) and Xvfb is installed. Needs Chromium; skipped without it.

const ResultSchema = z.object({ content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })), isError: z.boolean().optional() });
const TargetsSchema = z.array(z.looseObject({ type: z.string(), title: z.string() }));

const textOf = (answer: RpcMessage | undefined): string =>
    ResultSchema.parse(answer?.result)
        .content.map((block) => block.text ?? `[${block.type}]`)
        .join("\n");

const APP_PAGE = `<!doctype html><title>Stand-in app</title><button onclick="document.title='clicked'; this.textContent='Done'">Press me</button>`;

// What the stand-in prepare for the server's own browser answers: a call that reaches it was not routed to the app.
const WEB_REFUSAL = "the web browser is not started in this test";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
        await cleanup();
    }
});

// The displays the tests started go once nothing holds them; waited for, so no X server outlives the file.
afterAll(async () => {
    for (const key of [ANONYMOUS_BROWSER_SERVER, ELECTRON_DISPLAY]) {
        const display = displayOf(key);
        releaseDisplay(key);
        if (display !== undefined) {
            await pollUntil(async () => !(await displayAnswers(display)), { intervalMs: 50, timeoutMs: 5_000 });
        }
    }
});

const ELECTRON_DISPLAY = "app-attach-electron";

const chromiumPath = async (): Promise<string | undefined> => {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined;
};

const answers = async (port: number): Promise<boolean> =>
    fetch(`http://127.0.0.1:${String(port)}/json/version`, { signal: AbortSignal.timeout(1_000) }).then(
        (response) => response.ok,
        () => false,
    );

// The titles of the app's windows, as its DevTools door lists them.
const windowTitles = async (port: number): Promise<string[]> => {
    const response = await fetch(`http://127.0.0.1:${String(port)}/json/list`, { signal: AbortSignal.timeout(2_000) });
    return TargetsSchema.parse(await response.json())
        .filter((target) => target.type === "page")
        .map((target) => target.title);
};

// How many @playwright/mcp backends are attached to the app on `port` right now, read off every process's command line.
const attachedBackends = async (port: number): Promise<number> => {
    const pids = (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry));
    const commands = await Promise.all(pids.map((pid) => readFile(join("/proc", pid, "cmdline"), "utf8").catch(() => "")));
    return commands.filter((command) => command.includes("--cdp-endpoint") && command.includes(`:${String(port)}/devtools/browser/`)).length;
};

const backendsGone = async (port: number): Promise<boolean> => pollUntil(async () => (await attachedBackends(port)) === 0, { intervalMs: 50, timeoutMs: 5_000 });

// A program the test started, ended with it.
const started = (child: ChildProcess): ChildProcess => {
    cleanups.push(() => {
        child.kill("SIGKILL");
    });
    return child;
};

const tempDir = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "app-attach-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    return dir;
};

interface Session {
    readonly router: BrowserRouter;
    readonly call: (name: string, args?: Record<string, unknown>) => Promise<string>;
}

// The `browser` router as a turn with no signed-in account mounts it, its own browser refused unless `prepare` brings
// one up; `manifest` lays a turn's accounts over it.
const session = async (
    root: string,
    owners: Record<string, { readonly port: number }>,
    prepare?: RouterDeps["prepare"],
    manifest: Partial<RouterManifest> = { soleOwner: ANONYMOUS_BROWSER_SERVER },
): Promise<Session> => {
    const router = createBrowserRouter(
        { accounts: {}, owners, backendEnv: {}, appAttach: true, ...manifest },
        {
            toolSchemas: browserToolSchemas,
            prepare: prepare ?? (async () => ({ refusal: WEB_REFUSAL })),
            attach: (socket) => prepareAttachedApp(root, socket),
        },
    );
    cleanups.push(() => router.close());
    await router.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    let id = 0;
    return {
        router,
        call: async (name, args = {}) => {
            id += 1;
            return textOf(await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }));
        },
    };
};

const refOf = (snapshot: string, name: string): string => {
    const ref = new RegExp(`button "${name}" \\[ref=(e\\d+)\\]`).exec(snapshot)?.[1] ?? "";
    expect(ref).toMatch(/^e\d+$/);
    return ref;
};

test("an app started with a debugging port is driven by ref, and outlives disconnect, browser_close and the turn's end", async () => {
    const executable = await chromiumPath();
    if (executable === undefined) {
        return;
    }
    const dir = await tempDir();
    await writeFile(join(dir, "index.html"), APP_PAGE);
    const port = await freePort();
    const app = started(
        spawn(
            executable,
            ["--headless=new", "--no-sandbox", "--no-first-run", `--remote-debugging-port=${String(port)}`, `--user-data-dir=${join(dir, "profile")}`, pathToFileURL(join(dir, "index.html")).href],
            { stdio: "ignore" },
        ),
    );
    expect(await pollUntil(async () => (await answers(port)) && (await windowTitles(port)).includes("Stand-in app"), { intervalMs: 100, timeoutMs: 20_000 })).toBe(true);
    const { router, call } = await session(dir, { [ANONYMOUS_BROWSER_SERVER]: { port: 0 } });
    const listed = z.object({ tools: z.array(z.object({ name: z.string() }).loose()) }).parse((await router.handle({ jsonrpc: "2.0", id: 100, method: "tools/list" }))?.result);
    expect(listed.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(["browser_connect", "browser_disconnect", "browser_snapshot"]));

    const connected = await call("browser_connect", { endpoint: String(port) });
    expect(connected).toContain("### Connected\nThe browser_* calls on this server that name no `account` now drive ");
    expect(connected).toContain(`at 127.0.0.1:${String(port)} (1 window)`);
    expect(connected).toContain("Page Title: Stand-in app");
    expect(await call("browser_click", { element: "Press me", target: refOf(connected, "Press me") })).not.toContain("### Error");
    expect(await windowTitles(port)).toEqual(["clicked"]);
    expect(await call("browser_snapshot")).toContain('button "Done"');
    expect(router.live()).toEqual([`app@127.0.0.1:${String(port)}`]);

    // Disconnected: its backend is gone, the app and its window are not, and calls are the server's own browser's again.
    expect(await call("browser_disconnect")).toContain("the app keeps running");
    expect(await backendsGone(port)).toBe(true);
    expect(app.exitCode).toBeNull();
    expect(await windowTitles(port)).toEqual(["clicked"]);
    expect(await call("browser_snapshot")).toContain(WEB_REFUSAL);
    expect(router.live()).toEqual([]);

    // Connected again it is as it was left, and browser_close detaches rather than closing its window.
    expect(await call("browser_connect", { endpoint: `http://localhost:${String(port)}` })).toContain('button "Done"');
    expect(await call("browser_close")).toContain("browser_close detached from");
    expect(await backendsGone(port)).toBe(true);
    expect(await windowTitles(port)).toEqual(["clicked"]);

    // The turn ends with the app attached: the router closes with the lease and takes only the backend with it.
    expect(await call("browser_connect", { endpoint: String(port) })).toContain("### Connected");
    expect(await attachedBackends(port)).toBe(1);
    router.close();
    expect(await backendsGone(port)).toBe(true);
    expect(app.exitCode).toBeNull();
    expect(await answers(port)).toBe(true);
    expect(await windowTitles(port)).toEqual(["clicked"]);
    // The app's cold start (waited on for up to 20 s) and three attaches (each up to 15 s) on a shared container.
}, 90_000);

// Attaching takes over the calls that name no `account`; a call naming a signed-in account still reaches that account.
test("with an app attached, a call naming an account still acts as that account", async () => {
    const executable = await chromiumPath();
    if (executable === undefined) {
        return;
    }
    const dir = await tempDir();
    await writeFile(join(dir, "index.html"), APP_PAGE);
    const port = await freePort();
    started(
        spawn(
            executable,
            ["--headless=new", "--no-sandbox", "--no-first-run", `--remote-debugging-port=${String(port)}`, `--user-data-dir=${join(dir, "profile")}`, pathToFileURL(join(dir, "index.html")).href],
            { stdio: "ignore" },
        ),
    );
    expect(await pollUntil(async () => (await answers(port)) && (await windowTitles(port)).includes("Stand-in app"), { intervalMs: 100, timeoutMs: 20_000 })).toBe(true);
    const { call } = await session(dir, { [ANONYMOUS_BROWSER_SERVER]: { port: 0 }, reddit: { port: 0 } }, async (owner) => ({ refusal: `${owner} is not up` }), {
        accounts: { [ANONYMOUS_BROWSER_SERVER]: ANONYMOUS_BROWSER_SERVER, reddit: "reddit" },
        defaultOwner: ANONYMOUS_BROWSER_SERVER,
    });
    expect(await call("browser_connect", { endpoint: String(port) })).toContain("### Connected");
    expect(await call("browser_snapshot")).toContain("Press me");
    expect(await call("browser_snapshot", { account: "reddit" })).toContain("reddit is not up");
    expect(await call("browser_snapshot", { account: ANONYMOUS_BROWSER_SERVER })).toContain("Press me");
    expect(await call("browser_disconnect")).toContain("the app keeps running");
    // The app's cold start (waited on for up to 20 s) and one attach (up to 15 s) on a shared container.
}, 90_000);

test("the sandbox's own agent browser is refused by what launched it, and an endpoint off loopback by its address", async () => {
    if ((await chromiumPath()) === undefined) {
        return;
    }
    const root = await tempDir();
    const webPort = await freePort();
    const { router, call } = await session(root, { [ANONYMOUS_BROWSER_SERVER]: { port: webPort } }, (owner, port) => prepareBrowserOwner([], root, owner, port));
    expect(await call("browser_connect", { endpoint: "http://10.1.2.3:9222" })).toContain("not this sandbox's loopback");
    expect(router.live()).toEqual([]);

    expect(await call("browser_navigate", { url: "data:text/html,<title>web</title>" })).toContain("Page Title: web");
    expect(await pollUntil(() => answers(webPort), { intervalMs: 100, timeoutMs: 10_000 })).toBe(true);
    expect(await call("browser_connect", { endpoint: String(webPort) })).toContain(`127.0.0.1:${String(webPort)}: it is one of this sandbox's own agent browsers`);
    expect(router.live()).toEqual([ANONYMOUS_BROWSER_SERVER]);
    // A headed `web` Chromium's cold start on Xvfb before its port can be refused, as slow as the first test's.
}, 90_000);

const ELECTRON = process.env["INTENTIC_TEST_ELECTRON"];

const ELECTRON_MAIN = `const { app, BrowserWindow } = require("electron");
app.whenReady().then(() => new BrowserWindow({ width: 800, height: 600 }).loadFile(require("node:path").join(__dirname, "index.html")));
app.on("window-all-closed", () => app.quit());
`;

test("an Electron app on an X display is driven by ref the same way, and keeps running once detached", async () => {
    if (ELECTRON === undefined || !existsSync(ELECTRON) || !existsSync("/usr/bin/Xvfb")) {
        return;
    }
    const dir = await tempDir();
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "stand-in", main: "main.js" }));
    await writeFile(join(dir, "main.js"), ELECTRON_MAIN);
    await writeFile(join(dir, "index.html"), APP_PAGE);
    const display = await ensureDisplay(ELECTRON_DISPLAY);
    const port = await freePort();
    // As root, Electron refuses to start without --no-sandbox; no accessibility switch is needed for the snapshot, which
    // @playwright/mcp reads from the page itself.
    const app = started(spawn(ELECTRON, [dir, `--remote-debugging-port=${String(port)}`, "--no-sandbox"], { env: { ...process.env, DISPLAY: display.name }, stdio: "ignore" }));
    expect(await pollUntil(async () => (await answers(port)) && (await windowTitles(port)).includes("Stand-in app"), { intervalMs: 100, timeoutMs: 30_000 })).toBe(true);
    const { call } = await session(dir, { [ANONYMOUS_BROWSER_SERVER]: { port: 0 } });

    const connected = await call("browser_connect", { endpoint: String(port) });
    expect(connected).toMatch(/now drive Electron \d+\.\d+\.\d+ at 127\.0\.0\.1:\d+ \(1 window\)/);
    expect(await call("browser_click", { element: "Press me", target: refOf(connected, "Press me") })).not.toContain("### Error");
    expect(await call("browser_snapshot")).toContain('button "Done"');
    expect(await call("browser_close")).toContain("the app keeps running");
    expect(await backendsGone(port)).toBe(true);
    expect(app.exitCode).toBeNull();
    expect(await windowTitles(port)).toEqual(["clicked"]);
    // Electron's cold start on a fresh Xvfb is waited on for up to 30 s, past the default per-test timeout.
}, 90_000);
