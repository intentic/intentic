import { existsSync } from "node:fs";
import { CAPABILITY_KIND_TRAITS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { freePort as bindEphemeral } from "@intentic/base/fs";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { opt } from "../../opt.js";
import { workloadStamp } from "../../seams/workload-stamp.js";
import { browserOutputDir } from "../cast/browser-artifacts.js";
import type { AgentTool } from "../../agent/tools/agent-tools.js";
import type { TurnLease } from "../../agent/tools/turn-mounts.js";
import type { BrowserBackendSpec } from "./backend/browser-backend.js";
import { type BrowserRouterFactory, createSchemaCache, type McpToolSchema, type RouterManifest } from "./browser-router.js";
import { browserConfigDir, sweepBrowserScratch } from "./backend/browser-scratch.js";
import { type ProfileExit, resolveProfileExit } from "../sessions/browser-exit.js";
import { AGENT_WINDOW_ARGS, type Display, displayAnswers, ensureDisplay, holdDisplay } from "../cast/display.js";
import { acceptLanguage, browserFingerprint, type BrowserFingerprint } from "../sessions/fingerprint.js";
import { claimProfile, holdProfile } from "../sessions/sharing/agent-browsers.js";
import type { AgentBrowser } from "../sessions/sharing/running-browsers.js";
import { readyProtectedVideo } from "../sessions/protected-video.js";
import { isProfileOpen, launchSessionDir, passkeyPath, profileOwner } from "../sessions/session-store.js";
import { ensureStealthScript } from "../sessions/stealth.js";
import { SOFTWARE_GL_ARGS, SOFTWARE_WEBGPU_ARGS, softwareRenderingEnv } from "../sessions/rendering/software-rendering.js";
import { ANONYMOUS_BROWSER_SERVER, ROUTED_BROWSER_SERVER } from "./browser-servers.js";
import { coveredHostsOf } from "./account-hosts.js";

// Pure wiring over Microsoft's @playwright/mcp; no browser tools of our own.
// One mount, `browser`, a router with one backend per profile owner, spawned only when a call names it: `web`, the
// credential-free in-memory profile (--isolated) a call naming no `account` acts in, and every signed-in
// account/identity by its `account`.

export { ANONYMOUS_BROWSER_SERVER, ROUTED_BROWSER_SERVER } from "./browser-servers.js";

const nodeRequire = createRequire(import.meta.url);
let mcpCli: string | undefined;
// Schema cache key: tool list is a property of the MCP version; filled beside the CLI resolution below.
let mcpVersion = "unknown";

// Resolves the @playwright/mcp CLI from its package.json bin (version-stable, not a hardcoded path).
// Memoized; throws only if the dep is absent.
const resolveMcpCli = (): string => {
    if (mcpCli !== undefined) {
        return mcpCli;
    }
    const pkgJsonPath = nodeRequire.resolve("@playwright/mcp/package.json");
    const pkg = nodeRequire("@playwright/mcp/package.json") as { bin: string | Record<string, string>; version?: string };
    const rel = typeof pkg.bin === "string" ? pkg.bin : (Object.values(pkg.bin)[0] ?? "cli.js");
    mcpVersion = pkg.version ?? "unknown";
    mcpCli = join(dirname(pkgJsonPath), rel);
    return mcpCli;
};

// Issued ports stay unreissued while a bind race could be live; issued is capped so old turns don't linger.
const ISSUED_MEMORY = 256;
const issued: number[] = [];

const freePort = async (): Promise<number> => {
    for (let attempt = 0; attempt < 8; attempt++) {
        const port = await bindEphemeral();
        if (!issued.includes(port)) {
            issued.push(port);
            issued.splice(0, Math.max(0, issued.length - ISSUED_MEMORY));
            return port;
        }
    }
    // Every retry hit an already-issued port; returns one anyway rather than looping, unwatchable but still running.
    return bindEphemeral();
};

// Gives pages document.modelContext, so the agent can call the WebMCP tools of a site it builds or reads
// (browser-router.ts, browser_webmcp_call). The blink switch, not --enable-features: Playwright passes its own
// --enable-features and Chromium keeps only the last copy of a switch. The credential-free browser only: on a signed-in
// profile, a modelContext on every site is a trait real Chrome users don't share, one more thing to fingerprint.
export const WEBMCP_LAUNCH_ARG = "--enable-blink-features=WebMCP";

// What every agent browser waits on one action, and on one navigation. Upstream's 5s action default timed out on a page
// that renders a game in software: a SwiftShader frame takes 1-3s, and a screenshot waits for one (82 "Timeout 5000ms
// exceeded" screenshots, 52 clicks, types and waits in one sandbox's audit, 2026-11-03). 30s still ends a click on an
// element that will never be there inside one call.
const ACTION_TIMEOUT_MS = 30_000;
const NAVIGATION_TIMEOUT_MS = 60_000;

// A key or wheel scroll lands before the tool answers, rather than animating for most of a second after it: read at
// once, `End` on a long page still said scrollY 0 and 800ms later 8713 of 8803, which a benchmark took for keys never
// reaching the page, and a screenshot right after a scroll caught it mid-way (2026-11-30). Agent-driven browsers only:
// the person's own windows (owner-browser.ts) keep the scrolling they read the web with.
const INSTANT_SCROLL_ARG = "--disable-smooth-scrolling";

// --remote-debugging-port lets browser-sessions.ts attach; it rides in a --config file, the only seam offered.
// A nonce, not owner+port: a port can recur before its old config file expires, and wx would collide on the name.
// Owner and port stay in the name for reading a directory by eye.
// `fingerprint` is the device a signed-in profile presents; the credential-free browser has none and runs with the
// sandbox's own clock and language.
export const writeBrowserConfig = async (
    server: string,
    port: number,
    fingerprint: BrowserFingerprint | undefined,
    // Display this browser is headed on, if headed at all; its size becomes the window's, absent means headless.
    display?: Display | undefined,
    exit?: ProfileExit | undefined,
    extraArgs: readonly string[] = [],
): Promise<string> => {
    const path = join(await browserConfigDir(), `${server}-${port}-${randomBytes(4).toString("hex")}.json`);
    const clock =
        fingerprint === undefined
            ? undefined
            : {
                  locale: fingerprint.locale,
                  timezoneId: fingerprint.timezoneId,
                  extraHTTPHeaders: { "Accept-Language": acceptLanguage(fingerprint.languages) },
              };
    // contextOptions carries clock/language, read before JS runs; Accept-Language is explicit to match languages.
    // viewport: null fills the window instead of CDP emulating a size.
    const config = {
        browser: {
            launchOptions: {
                args: [
                    `--remote-debugging-port=${port}`,
                    ...(display === undefined ? [] : AGENT_WINDOW_ARGS),
                    ...SOFTWARE_GL_ARGS,
                    INSTANT_SCROLL_ARG,
                    ...extraArgs,
                ],
                ...(exit === undefined ? {} : { proxy: { server: exit.proxy } }),
            },
            contextOptions: {
                ...(display === undefined ? {} : { viewport: null }),
                ...clock,
            },
        },
        // The pause @playwright/mcp takes after every click, type, key, evaluate, drag, upload and dialog (its
        // waitForCompletion), and again after any requests the action set off have answered; upstream's 500ms
        // default was a third of a second per action spent waiting on nothing (2026-10-20). Measured on 0.0.83: a
        // click went from ~525ms to ~175ms (~1030ms to ~580ms with a request), and a change made synchronously, on the
        // next frame, 100ms later on a timer, or once a fetch answered was still in the click's own snapshot; at 150 a
        // change made on a bare 300ms timer was not. 350, not 150: a 250-300ms debounce (a search box, a menu) is
        // common, and an agent that acts on the snapshot from before it costs a round trip of its own, far more than
        // the 200ms saved. A change a page makes on a bare timer past ~330ms is for browser_wait_for on its text.
        timeouts: { settle: 350, action: ACTION_TIMEOUT_MS, navigation: NAVIGATION_TIMEOUT_MS },
    };
    await writeFile(path, JSON.stringify(config), { flag: "wx", mode: 0o600 });
    return path;
};

// The capabilities every backend runs with beyond upstream's core: `vision` adds the coordinate tools
// (browser_mouse_click_xy, _move_xy, _drag_xy, _down, _up, _wheel), the only way to act on what a screenshot shows and
// no snapshot names: a canvas or WebGL game, a map, a chart. Before them, a click there meant writing Playwright into
// browser_run_code_unsafe (2026-11-30). The probe and its cache key carry the same list (browserToolSchemas), so a
// list cached before a capability was added is never served.
const BROWSER_CAPS = ["vision"] as const;
const CAPS_ARGS = ["--caps", BROWSER_CAPS.join(",")];

// V8 by default lets what Playwright drops pile up to four times what it keeps before it collects. Collecting at half as
// much again instead, 72 loads of a page of 1,000 modules left a server at 480 MB, not 971, for 3 s more CPU on 26
// (2026-12-22). A ceiling on the heap would do that too, and end the browser when it is met.
// What it keeps is bounded by patches/playwright-core@1.64.0-alpha-1790635538000.patch: upstream's tab lists every
// request until the agent itself navigates, so a page that reloads itself grew one by 9 KB a request without end, and 12
// servers passed 2 GB in a week (2026-12-26).
// Patched, a tab lists 2,000, letting successful static files go first, and the headers and bodies of the last 4,000 stay.
const HEAP_ARGS = ["--heap-growing-percent=50"];

// Opt-in: the path of a native server that takes @playwright/mcp's flags and answers as it does (blood-cdp-mcp), run in
// place of Node and the CLI. Read on every spawn, so a daemon follows a change of it; unset or empty changes nothing.
const bloodMcpBin = (): string | undefined => process.env["INTENTIC_BLOOD_MCP_BIN"] || undefined;

const mcpCommand = (cli: string, nodeArgs: readonly string[] = HEAP_ARGS): { readonly command: string; readonly args: readonly string[] } => {
    const bin = bloodMcpBin();
    return bin === undefined ? { command: process.execPath, args: [...nodeArgs, cli] } : { command: bin, args: [] };
};

// What the tool list is a property of: a CLI's version, or the native binary as it stands on disk, which can be rebuilt
// in place.
const mcpBuild = async (): Promise<string> => {
    const bin = bloodMcpBin();
    if (bin === undefined) {
        return mcpVersion;
    }
    const file = await stat(bin).catch(() => undefined);
    return `blood-${Math.trunc(file?.mtimeMs ?? 0)}-${file?.size ?? 0}`;
};

/**
 * One launched browser's @playwright/mcp (or opt-in native server). Points it at our own installed Chromium via
 * --executable-path, not a pinned dependency version; --no-sandbox since the container is the isolation boundary. Headed
 * on Xvfb where there is a display, so it isn't fingerprinted as headless. --output-dir: without one, every auto-named
 * screenshot, snapshot and console log went to `.playwright-mcp/` under the daemon's cwd, the owner's main tree (1,870
 * files there by 2026-10-26).
 */
export const launchedBrowserSpec = (
    { cli, executablePath }: BrowserRuntime,
    at: { readonly configPath: string; readonly outputDir: string; readonly display: Display | undefined },
    // Whose browser it is: its profile and disguise, or none of either.
    own: readonly string[],
): BrowserBackendSpec => {
    // DISPLAY is stripped, not left as it is, so a headless Chromium can't inherit one pointing at the wrong X server.
    const { DISPLAY: _inherited, ...env } = softwareRenderingEnv(process.env, executablePath);
    const { command, args } = mcpCommand(cli);
    return {
        command,
        args: [
            ...args,
            "--config",
            at.configPath,
            "--browser",
            "chromium",
            "--executable-path",
            executablePath,
            "--no-sandbox",
            ...own,
            ...(at.display === undefined ? ["--headless"] : []),
            "--output-dir",
            at.outputDir,
            ...CAPS_ARGS,
        ],
        env: { ...env, ...opt("DISPLAY", at.display?.name) },
    };
};

// The socket already answered apps/app-attach.ts's probe, so a slow attach is a busy app, not a closed port.
const APP_ATTACH_TIMEOUT_MS = 15_000;

// A backend attached to a Chromium-based app the agent started in this sandbox (apps/app-attach.ts): --cdp-endpoint to its
// DevTools browser socket, and none of the launch flags, since it launches nothing. @playwright/mcp then drives the
// app's own default context (its windows), and its close only disconnects. The config carries the same timeouts as
// every other backend's; its launch options are read by nothing here.
const attachedAppSpec = (cli: string, socket: string, outputDir: string, configPath: string): BrowserBackendSpec => ({
    command: mcpCommand(cli).command,
    args: [...mcpCommand(cli).args, "--config", configPath, "--cdp-endpoint", socket, "--cdp-timeout", String(APP_ATTACH_TIMEOUT_MS), "--output-dir", outputDir],
    env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
});

/** The backend for one attached app: the @playwright/mcp CLI is all it needs of the browser runtime. */
export const prepareAttachedApp = async (root: string, socket: string): Promise<BrowserBackendSpec | { readonly refusal: string }> => {
    const runtime = await browserRuntime();
    if (runtime === undefined) {
        return { refusal: "the browser tools are not installed in this sandbox: rebuild it from the Environment card first" };
    }
    const port = Number(new URL(socket).port);
    return attachedAppSpec(runtime.cli, socket, browserOutputDir(root), await writeBrowserConfig("app", port, undefined));
};

// Bounds browser_evaluate and browser_run_code_unsafe, which await a page promise Playwright never times out on its own.
// Five minutes, not two: a WebGPU or WebGL game booting on SwiftShader took 30-180s to its first frame, and an evaluate
// waiting on it died at 120s with the game nearly up.
const BROWSER_CALL_TIMEOUT_MS = 300_000;

// Budget for bringing a bound owner's cold exit up; paid once by the first turn after a cold start.
const EXIT_START_BUDGET_MS = 10_000;

// What both server kinds need before either can run.
interface BrowserRuntime {
    readonly cli: string;
    readonly executablePath: string;
}

const browserRuntime = async (): Promise<BrowserRuntime | undefined> => {
    try {
        const cli = resolveMcpCli();
        const { chromium } = await import("playwright");
        const executablePath = chromium.executablePath();
        // executablePath() never throws for a missing browser; existence on disk is the only honest probe.
        return existsSync(executablePath) ? { cli, executablePath } : undefined;
    } catch {
        // @playwright/mcp or playwright missing: no browser tools, rather than breaking the turn.
        return undefined;
    }
};

// Per-turn output: the mounted servers, the account-to-owner map behind `browser`, each owner's port, and its passkey
// store. Ports/passkeys ride with servers since watching and passkey arming both key off the same owner. The routers
// close with the turn's lease, which the turn's loop releases when it ends (turn-tools.ts).
export interface BrowserTurnTools {
    readonly servers: readonly AgentTool[];
    // Account or identity id to profile owner; owners map to themselves.
    readonly accounts: Record<string, string>;
    readonly ports: Record<string, number>;
    // Owner to passkey store path; absent for `web`, which holds no identity.
    readonly passkeys: Record<string, string>;
}

// What a backend holds for its whole life (browser-router.ts BackendSupport): its display under `key`, since it
// relaunches Chromium there on the call after a browser_close, and, for a signed-in owner, the profile of the same name.
interface BackendHolds {
    readonly key: string;
    readonly display: Display;
    readonly profile: boolean;
}

const holdFor = ({ key, profile }: BackendHolds, browser: AgentBrowser): (() => void) => {
    const unholdDisplay = holdDisplay(key);
    const unholdProfile = profile ? holdProfile(key, browser) : undefined;
    return () => {
        unholdProfile?.();
        unholdDisplay();
    };
};

const held = (spec: BrowserBackendSpec, holds: BackendHolds): BrowserBackendSpec => ({
    ...spec,
    support: { hold: (browser) => holdFor(holds, browser), standing: () => displayAnswers(holds.display) },
});

const NO_BROWSER_TOOLS: BrowserTurnTools = { servers: [], accounts: {}, ports: {}, passkeys: {} };

const schemaCache = createSchemaCache();

// The tool list every router serves: a property of the @playwright/mcp version and the capabilities it runs with, and
// nothing else, so it is probed from an isolated headless server once per version and capability set, and read from
// disk by every later daemon.
export const browserToolSchemas = async (): Promise<readonly McpToolSchema[]> => {
    const runtime = await browserRuntime();
    if (runtime === undefined) {
        throw new Error("no browser is installed in this sandbox");
    }
    const { command, args } = mcpCommand(runtime.cli, []);
    return schemaCache(join(await browserConfigDir(), `tools-${await mcpBuild()}-${BROWSER_CAPS.join("+")}.json`), {
        command,
        args: [...args, "--browser", "chromium", "--executable-path", runtime.executablePath, "--no-sandbox", "--isolated", "--headless", ...CAPS_ARGS],
    });
};

// Everything a browser costs to have — its X display, its exit, its fingerprint, its config file and the
// @playwright/mcp process itself — is paid here, on the first call that names this owner, never at turn setup. A turn
// that mentions no browser starts no process, which is the whole point of the router standing in front.
// An owner that cannot come up refuses here rather than being dropped from the roster at plan time: the model then
// reads why, instead of finding an account it was told it had silently missing.
export const prepareBrowserOwner = async (
    capabilities: readonly Capability[],
    root: string,
    owner: string,
    // The port this turn already reserved for the owner, so the session view attaches where it was told to.
    port: number,
    // The conversation asking, which another agent giving up the account for it is told.
    conversationId?: string,
): Promise<BrowserBackendSpec | { readonly refusal: string }> => {
    const runtime = await browserRuntime();
    if (runtime === undefined) {
        return { refusal: "no browser is installed in this sandbox: rebuild it from the Environment card first" };
    }
    // One display per browser, not shared: the pointer is an X-server property, sharing one would overlap windows.
    if (owner === ANONYMOUS_BROWSER_SERVER) {
        // The only browser allowed to fall back to headless: it carries no identity, so nothing is fingerprinted as a
        // bot on an account's behalf.
        const webDisplay = await ensureDisplay(ANONYMOUS_BROWSER_SERVER).catch(() => undefined);
        // WebGPU on SwiftShader here and not on the signed-in profiles: this is the browser an agent tests its own game
        // in, and a signed-in profile presents desktop Linux Chrome, where WebGPU is off and a SwiftShader adapter beside
        // its disguised WebGL renderer would contradict it.
        // --isolated keeps it credential-free and lets concurrent turns each have one, unlike a shared profile directory. No
        // init script: with no identity there is nothing to disguise, and what it is mostly pointed at is the agent's own
        // localhost. The stealth script it used to get reported a seeded desktop GPU over SwiftShader, and agents
        // benchmarking a game took that for the hardware it ran on (2026-11-03).
        const spec = launchedBrowserSpec(
            runtime,
            {
                configPath: await writeBrowserConfig(ANONYMOUS_BROWSER_SERVER, port, undefined, webDisplay, undefined, [WEBMCP_LAUNCH_ARG, ...SOFTWARE_WEBGPU_ARGS]),
                outputDir: browserOutputDir(root),
                display: webDisplay,
            },
            ["--isolated"],
        );
        return webDisplay === undefined ? spec : held(spec, { key: ANONYMOUS_BROWSER_SERVER, display: webDisplay, profile: false });
    }
    // One agent at a time: another's browser on this account is waited for, or named.
    const userDataDir = await launchSessionDir(root, owner);
    const taken = await claimProfile(owner, userDataDir, conversationId);
    if (taken !== undefined) {
        return { refusal: taken };
    }
    // Taken by the login window since this turn's manifest was written; two Chromiums on one profile corrupt it.
    // Checked before anything is started, so a refused call costs no display and no exit.
    if (isProfileOpen(owner)) {
        return { refusal: `${owner} is open in a login window right now; close it before the agent drives that browser.` };
    }
    // A bound exit that won't come up refuses, rather than falling back to the sandbox's own address.
    const bound = await resolveProfileExit(capabilities, owner, EXIT_START_BUDGET_MS).catch((error: unknown) => ({
        refusal: `${owner}: its exit could not be resolved (${errorMessage(error)})`,
    }));
    if (bound !== undefined && "refusal" in bound) {
        return bound;
    }
    // Logged-in browsers require the display; one that won't start refuses rather than shipping a headless browser, with
    // display.ts's own reason, which tells a missing Xvfb (rebuild) from one that did not come up (no rebuild helps).
    const display = await ensureDisplay(owner).catch((error: unknown) => ({ failed: errorMessage(error) }));
    if ("failed" in display) {
        return { refusal: `${owner}: no X display could be started for it (${display.failed}), so it was not opened headless instead.` };
    }
    const exit = bound?.exit;
    // One device per owner (fingerprint.ts); a bound profile's clock matches its exit's country, not the sandbox's.
    const fingerprint = await browserFingerprint(root, owner, exit?.place);
    await readyProtectedVideo(root, userDataDir, runtime.executablePath);
    const spec = launchedBrowserSpec(
        runtime,
        { configPath: await writeBrowserConfig(owner, port, fingerprint, display, exit), outputDir: browserOutputDir(root), display },
        ["--user-data-dir", userDataDir, "--init-script", await ensureStealthScript(root, owner, fingerprint)],
    );
    return held(spec, { key: owner, display, profile: true });
};

// One router, and one backend per profile owner behind it: identities share one with born accounts; two standalone get
// two. `anonymous` controls the credential-free browser (the router's default owner): a different question from whose
// name this turn may use.
// Nothing here spawns a process, starts a display or resolves an exit: the routers live in this daemon and are reached
// at its one MCP door as the turn's mounts, and this only declares what the turn *may* reach, at the cost of a reserved
// port per owner. The router answers the handshake and the tool list from a schema cache, so a turn that never calls a
// browser tool never pays for one.
export const browserServersOf = async (
    capabilities: readonly Capability[],
    root: string,
    mounts: { readonly routers: BrowserRouterFactory; readonly lease: Pick<TurnLease, "open"> },
    anonymous = true,
    // Stamped onto the backends a router spawns, so the process scan attributes a browser to its conversation.
    conversationId?: string,
    // Each granted browser account to the hosts it signs in on (account-hosts.ts accountSitesOf): the credential-free
    // browser names that account's own browser when it is pointed at one of them.
    accountSites: Readonly<Record<string, readonly string[]>> = {},
): Promise<BrowserTurnTools> => {
    const runtime = await browserRuntime();
    if (runtime === undefined) {
        return NO_BROWSER_TOOLS;
    }
    await sweepBrowserScratch(Date.now());
    const ports: Record<string, number> = {};
    const passkeys: Record<string, string> = {};
    const servers: AgentTool[] = [];
    // Not alwaysLoad: the router's schemas defer behind ToolSearch like every other MCP tool; system append names it.
    const mount = (name: string, manifest: Omit<RouterManifest, "backendEnv">): void => {
        const router = mounts.routers({ ...manifest, backendEnv: conversationId === undefined ? {} : workloadStamp(conversationId), conversationId });
        servers.push(mounts.lease.open({ name, target: { kind: "browser", router }, timeoutMs: BROWSER_CALL_TIMEOUT_MS }));
    };
    const coveredHosts = coveredHostsOf(accountSites);
    const granted = capabilities.filter((capability) => CAPABILITY_KIND_TRAITS[capability.kind].sandboxBrowser);
    const owners = new Set(granted.map((capability) => profileOwner(capability)).filter((owner) => !isProfileOpen(owner)));
    if (!anonymous && owners.size === 0) {
        return NO_BROWSER_TOOLS;
    }
    // Router's manifest: every granted id resolves to its profile owner; one held by the login window is left out.
    const accounts: Record<string, string> = {};
    for (const capability of granted) {
        const owner = profileOwner(capability);
        if (owners.has(owner)) {
            accounts[capability.id] = owner;
            accounts[owner] = owner;
        }
    }
    const backends: Record<string, { readonly port: number }> = {};
    if (anonymous) {
        ports[ANONYMOUS_BROWSER_SERVER] = await freePort();
        backends[ANONYMOUS_BROWSER_SERVER] = { port: ports[ANONYMOUS_BROWSER_SERVER] };
    }
    // Sequential, not Promise.all: freePort's don't-reissue guard reads and appends between awaits, so concurrent
    // callers can be handed the same port before either has claimed it.
    for (const owner of owners) {
        ports[owner] = await freePort();
        passkeys[owner] = passkeyPath(root, owner);
        backends[owner] = { port: ports[owner] };
    }
    // One server for every browser (browser-router.ts): the credential-free one is the owner a call naming no `account`
    // acts as, and the only one where the turn holds no signed-in account, whose schemas then carry no `account` at all.
    mount(ROUTED_BROWSER_SERVER, {
        accounts: anonymous ? { ...accounts, [ANONYMOUS_BROWSER_SERVER]: ANONYMOUS_BROWSER_SERVER } : accounts,
        owners: backends,
        ...opt("soleOwner", anonymous && owners.size === 0 ? ANONYMOUS_BROWSER_SERVER : undefined),
        ...opt("defaultOwner", anonymous ? ANONYMOUS_BROWSER_SERVER : undefined),
        ...opt("appAttach", anonymous ? true : undefined),
        ...opt("coveredHosts", anonymous && Object.keys(coveredHosts).length > 0 ? coveredHosts : undefined),
    });
    return { servers, accounts, ports, passkeys };
};
