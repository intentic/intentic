import type { ChildProcess } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { processIdentity, sameProcess, type ProcessIdentity } from "@intentic/base/proc-stat";
import { pidsOf } from "../../seams/session-processes.js";
import { dirname, join } from "node:path";
import { pollUntil } from "@intentic/base/async";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { Browser, BrowserContext } from "playwright";
import { z } from "zod";
import type { BrowserFingerprint } from "./fingerprint.js";
import { profileHolder } from "./session-store.js";
import { watchWindowFailures } from "./window-failures.js";
import { detachedStamp } from "../../seams/workload-stamp.js";
import { softwareRenderingEnv } from "./rendering/software-rendering.js";
import { type WindowGpu, windowGpu } from "./rendering/window-gpu.js";
import { WEBRTC_NO_LEAK_ARG } from "./stealth.js";
import { spawnAs } from "../../workload/workload-class.js";
import { untilReady, watchEntry } from "../events/until-ready.js";
import { ensureWindowSound } from "../media/cast-audio.js";
import { castdDir } from "../media/castd.js";
import { parseJsonWith } from "@intentic/base/json";
import { pathExists, readTextIfExists } from "@intentic/base/fs";

// The owner's own sign-in window: Chromium started as a plain process, with Playwright attached afterwards over CDP.
// Not launchPersistentContext: X's sign-in risk check refused a Google sign-in from every Playwright-launched window
// ("An unexpected error occurred") while the same binary, profile and address signed in when started plainly, with or
// without Playwright attached later. So everything a launch used to set through CDP comes from the process instead:
// the clock from TZ, the language from LANGUAGE and the profile's own preference, the proxy from --proxy-server.
// They are what a real machine would report anyway, with no emulation layer for a page to catch disagreeing with itself.

// Written by Chromium into the profile once it has picked its own debugging port (--remote-debugging-port=0): the port
// on the first line. A fixed port could already be anybody's.
const ACTIVE_PORT_FILE = "DevToolsActivePort";

// Not a Chromium switch (Chromium ignores it, and no page can see a command line): it marks the process as an owner's
// window, so a later launch can tell one a crashed daemon left running from the agent's own browser on the profile.
export const OWNER_WINDOW_FLAG = "--intentic-owner-window";

// Cold start on a busy container, the same budget browser-sessions.ts gives an attach.
const START_TIMEOUT_MS = 30_000;
// How long a graceful Browser.close gets to flush cookies before the process is killed.
const CLOSE_TIMEOUT_MS = 10_000;

export interface OwnerBrowserOptions {
    readonly executablePath: string;
    readonly userDataDir: string;
    readonly display: string;
    readonly fingerprint: BrowserFingerprint;
    // socks5://127.0.0.1:<port> of a bound exit; absent leaves by the sandbox's own address.
    readonly proxy?: string | undefined;
    // The window's own flags (display.ts CHROMIUM_WINDOW_ARGS).
    readonly windowArgs: readonly string[];
    // Unpacked extensions the window loads: the person's own window's tab helper (tab-helper.ts). Not seen by pages: an
    // extension with no content script and no web-accessible resource has nothing a site can probe for.
    readonly extensions?: readonly string[] | undefined;
    // Where the launch and close lines go (info level). Absent logs nothing.
    readonly log?: ((fields: Record<string, unknown>, message: string) => void) | undefined;
    // The GPU the window draws with (rendering/window-gpu.ts); absent draws in software. Found by the launch itself.
    readonly gpu?: WindowGpu | undefined;
}

export interface OwnerBrowser {
    // The profile's own context: the one Chromium opened, not one Playwright made.
    readonly context: BrowserContext;
    // Its DevTools HTTP endpoint, http://127.0.0.1:<port>: what a video view reads the tab in front off (front-tab.ts).
    readonly endpoint: string;
    // Closes Chromium gracefully (cookies flushed to the profile), killing it only if it does not exit in time.
    readonly close: () => Promise<void>;
}

// Flags the window runs with. Kept to what the window itself needs: Playwright's own default switches are not passed.
// --no-sandbox: the container is the isolation boundary, running as root.
// --disable-dev-shm-usage: avoids crashing on a container's tiny /dev/shm.
// --disable-blink-features=AutomationControlled: navigator.webdriver stays false, as on any desktop.
// --disable-infobars: no "Chrome for Testing" bar over the page in the owner's picture.
// WEBRTC_NO_LEAK_ARG (only when proxied): stops WebRTC UDP STUN from bypassing the SOCKS5 proxy and leaking the real IP.
export const ownerBrowserArgs = (options: Omit<OwnerBrowserOptions, "executablePath" | "display">): string[] => [
    OWNER_WINDOW_FLAG,
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-blink-features=AutomationControlled",
    "--disable-infobars",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${options.userDataDir}`,
    ...(options.proxy === undefined ? [] : [`--proxy-server=${options.proxy}`, WEBRTC_NO_LEAK_ARG]),
    ...(options.extensions === undefined || options.extensions.length === 0 ? [] : [`--load-extension=${options.extensions.join(",")}`]),
    ...(options.gpu?.args ?? []),
    ...options.windowArgs,
    "about:blank",
];

// The launch as one log line: how the window was started, with what, on which profile. The window's own failures are
// in no log, and the one time a sign-in refused inside it was chased, learning that the site turned away a
// Playwright-launched window (and not this one) took rebuilding the launch by hand. The proxy's address is a loopback
// port, but it is reported only as present: the line says how the window left, not where to reach its exit.
const describeLaunch = (options: Omit<OwnerBrowserOptions, "executablePath" | "log">, pid: number | undefined): Record<string, unknown> => ({
    launch: "spawn+cdp",
    pid,
    profile: options.userDataDir,
    display: options.display,
    proxy: options.proxy !== undefined,
    gpu: options.gpu !== undefined,
    locale: options.fingerprint.locale,
    timezone: options.fingerprint.timezoneId,
    args: ownerBrowserArgs(options).map((arg) => (arg.startsWith("--proxy-server=") ? "--proxy-server=<exit>" : arg)),
});

// Chromium on Linux takes its own locale (Intl's default) from LANGUAGE, ignoring --lang; glibc spells it de_DE.
const localeEnv = (locale: string): string => locale.replace("-", "_");

// Preferences a person sets in Settings, written before each launch so the profile holds them whatever was clicked
// since. A Preferences file this cannot read is left for Chromium, never written over.
//
// navigator.language(s) and Accept-Language come from the profile's language list (--accept-lang only reaches a
// headless browser), so it follows the fingerprint, a bound exit's country included.
//
// Translate's offer is off: the window leaves by the sandbox's own address, so a site answers in that country's
// language, and Chromium offered to translate nearly every page with a bubble over its top corner. Over a remote
// picture that bubble is a piece of browser chrome that can't be told from the page and covers it (2026-10-08). Pages
// cannot see the setting.
// The two sections written, read as far as this needs them; every other key, in them and beside them, is carried
// through untouched.
const PreferencesSchema = z.looseObject({
    intl: z.looseObject({ accept_languages: z.unknown().optional(), selected_languages: z.unknown().optional() }).optional(),
    translate: z.looseObject({ enabled: z.unknown().optional() }).optional(),
});

const readPreferences = async (path: string): Promise<z.infer<typeof PreferencesSchema> | undefined> => {
    // A profile never started has no file yet, which is a profile with nothing set.
    const text = await readFile(path, "utf8").catch(undefinedIfMissing);
    if (text === undefined) {
        return {};
    }
    // A file Chromium is mid-way through writing is its own, and left to it.
    return parseJsonWith(text, PreferencesSchema);
};

export const seedPreferences = async (userDataDir: string, languages: readonly string[]): Promise<void> => {
    const path = join(userDataDir, "Default", "Preferences");
    // a file that cannot be read (permissions, a directory in its place) is left for Chromium.
    const prefs = await readPreferences(path).catch(() => undefined);
    if (prefs === undefined) {
        return;
    }
    const wanted = languages.join(",");
    if (prefs.intl?.accept_languages === wanted && prefs.intl.selected_languages === wanted && prefs.translate?.enabled === false) {
        return;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
        path,
        JSON.stringify({
            ...prefs,
            intl: { ...prefs.intl, accept_languages: wanted, selected_languages: wanted },
            translate: { ...prefs.translate, enabled: false },
        }),
    );
};

// Every window starts with only the tab it is opened for. Chromium keeps the last windows' tabs in the profile's
// Sessions directory, and the --hide-crash-restore-bubble a window needs (no "Restore pages?" bubble over the picture)
// also tells it to reopen them, unasked, whenever the last run did not end cleanly: and a daemon restarting ends every
// window uncleanly. The person's own window came back after a sandbox update with every tab it had before beside the
// one they asked for, the picture on a tab the strip did not select (2026-10-08). Cookies, storage and sign-ins live
// elsewhere in the profile and stay. Bringing the person's own tabs back is the daemon's, in order and with the strip
// agreeing (own-tabs.ts), never Chromium's.
export const forgetTabs = async (userDataDir: string): Promise<void> => {
    await rm(join(userDataDir, "Default", "Sessions"), { recursive: true, force: true });
};

export const parseActivePort = (text: string): number | undefined => {
    const port = Number(text.split(/\r?\n/)[0]);
    return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
};

// Whether one process's arguments are an owner's window on this profile: the browser process itself, not one of its
// helpers (--type=renderer and the like).
export const isOwnerWindow = (argv: readonly string[], userDataDir: string): boolean =>
    argv.includes(OWNER_WINDOW_FLAG) && argv.includes(`--user-data-dir=${userDataDir}`) && !argv.some((arg) => arg.startsWith("--type="));

// Playwright's launch tied the browser's life to the daemon's through its pipe; a plain process outlives a daemon that
// crashes, holding the profile so every later window on it fails to start. The route's profile lock means no window
// of this daemon's is open on the profile when this runs, so a marked browser still on it is one of those, and goes.
const reapOrphans = async (userDataDir: string): Promise<void> => {
    const pids = await pidsOf("/proc");
    const cmdlines = await Promise.all(
        pids.map(async (pid) => ({ pid, argv: await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "") })),
    );
    const orphans: ProcessIdentity[] = [];
    for (const { pid, argv } of cmdlines) {
        if (!isOwnerWindow(argv.split("\0"), userDataDir)) {
            continue;
        }
        const path = `/proc/${pid}/cmdline`;
        // Confirm the profile belongs to the lifetime we are about to signal.
        const identity = processIdentity(pid);
        if (!identity || (await readFile(path, "utf8").catch(() => "")) !== argv || !sameProcess(identity)) {
            continue;
        }
        try {
            process.kill(pid, "SIGKILL");
            orphans.push(identity);
        } catch {
            // already gone between the scan and the kill.
        }
    }
    if (orphans.length === 0) {
        return;
    }
    // Chromium refuses a profile whose lock names a live pid; a killed one is cleared on the next start.
    // allow(product-polling): these are no child of this daemon (a crashed daemon's windows), so no exit event reaches it, and Node has no pidfd; bounded by CLOSE_TIMEOUT_MS, and only once per window opened over a profile an orphan held.
    await pollUntil(() => !orphans.some(sameProcess), { intervalMs: 50, timeoutMs: CLOSE_TIMEOUT_MS });
};

const hasExited = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;

// The port Chromium writes into its profile once it listens, read again each time that file is written (an inotify
// watch of the profile's folder), never on a clock; the browser exiting first ends the wait at once.
const waitForPort = async (child: ChildProcess, file: string): Promise<number> => {
    let port: number | undefined;
    const exit = new Promise<void>((resolve) => {
        if (hasExited(child)) {
            resolve();
        }
        child.once("exit", () => resolve());
    });
    const up = await untilReady({
        check: async () => {
            // No file yet, or one half written, is a browser still starting.
            port = parseActivePort((await readTextIfExists(file)) ?? "");
            return port !== undefined;
        },
        watch: (changed) => watchEntry(file, changed),
        gone: exit,
        timeoutMs: START_TIMEOUT_MS,
    });
    if (up && port !== undefined) {
        return port;
    }
    if (hasExited(child)) {
        throw new Error(`the browser exited while starting (${child.exitCode ?? child.signalCode})`);
    }
    throw new Error(`the browser did not open its debugging port within ${START_TIMEOUT_MS / 1000}s`);
};

const exited = (child: ChildProcess, ms: number): Promise<boolean> =>
    hasExited(child)
        ? Promise.resolve(true)
        : new Promise((resolve) => {
              const timer = setTimeout(() => resolve(false), ms);
              child.once("exit", () => {
                  clearTimeout(timer);
                  resolve(true);
              });
          });

export const launchOwnerBrowser = async (playwright: typeof import("playwright"), asked: OwnerBrowserOptions): Promise<OwnerBrowser> => {
    const options: OwnerBrowserOptions = { ...asked, gpu: asked.gpu ?? windowGpu() };
    // A file a previous run left behind would name a port nobody answers on any more.
    const portFile = join(options.userDataDir, ACTIVE_PORT_FILE);
    const [hasExe] = await Promise.all([pathExists(options.executablePath), reapOrphans(options.userDataDir)]);
    if (!hasExe) {
        throw new Error("browser not installed, rebuild the sandbox (Environment card) first");
    }
    // Before anything is written: Chromium started on a profile another one has open hands it the address and exits 0,
    // and what is written below would be written under that browser.
    const holder = await profileHolder(options.userDataDir);
    if (holder !== undefined) {
        throw new Error(`another browser is still open on this profile (process ${String(holder)}): close it and try again`);
    }
    // Its sound into a sink of its own, which the display's castd sends to whoever watches (cast-audio.ts);
    // independent of clearing stale port/session files and seeding preferences.
    const [, , , sound] = await Promise.all([
        rm(portFile, { force: true }),
        forgetTabs(options.userDataDir),
        seedPreferences(options.userDataDir, options.fingerprint.languages),
        ensureWindowSound(options.display, castdDir()),
    ]);
    // Stamped, so a window its daemon left open when it died is ended at the next boot (system/boot/generation-sweep.ts).
    // Never the GPU a `--gpus` sandbox inherited by accident (rendering/software-rendering.ts): the environment is stripped of it,
    // and the agent browsers' SwiftShader switches are not passed, since sign-in risk checks tell launches apart. Where
    // the sandbox has WSL2's GPU, a person's window draws on it on purpose (rendering/window-gpu.ts), with the switches a Linux
    // desktop runs on anyway and the variables that name Mesa's d3d12 driver.
    const env: NodeJS.ProcessEnv = {
        ...softwareRenderingEnv(process.env, options.executablePath),
        ...options.gpu?.env,
        ...detachedStamp("login-browser"),
        DISPLAY: options.display,
        TZ: options.fingerprint.timezoneId,
        LANGUAGE: localeEnv(options.fingerprint.locale),
    };
    if (sound !== undefined) {
        env["PULSE_SERVER"] = sound.server;
        env["PULSE_SINK"] = sound.sink;
        // A microphone that hears nothing: never another window's sink, whatever a page is allowed.
        env["PULSE_SOURCE"] = sound.microphone;
    }
    // Ranked as a service for the OOM killer: after an agent's command, before a turn's runtime.
    const child = spawnAs({ class: "service" }, options.executablePath, ownerBrowserArgs(options), { env, stdio: "ignore" });
    const log = options.log ?? ((): void => undefined);
    const openedAt = Date.now();
    log(describeLaunch(options, child.pid), "owner browser: launched");
    let browser: Browser | undefined;
    let endpoint: string;
    try {
        endpoint = `http://127.0.0.1:${await waitForPort(child, portFile)}`;
        browser = await playwright.chromium.connectOverCDP(endpoint);
    } catch (err) {
        child.kill("SIGKILL");
        throw err;
    }
    const context = browser.contexts()[0];
    if (context === undefined) {
        child.kill("SIGKILL");
        throw new Error("the browser opened without its profile's context");
    }
    const attached = browser;
    const failures = watchWindowFailures(context);
    let closing: Promise<void> | undefined;
    // A window that ends without close() (a crash, the owner quitting Chromium from its own menu) says so: the route
    // only learns of it from a picture that stops.
    child.once("exit", (code, signal) => {
        if (closing === undefined) {
            log({ pid: child.pid, code, signal, openMs: Date.now() - openedAt, failures: failures.summary() }, "owner browser: exited unasked");
        }
    });
    const close = (): Promise<void> => {
        closing ??= (async () => {
            failures.stop();
            // Browser.close is Chromium's own orderly shutdown, which writes cookies out; Playwright's close() on a
            // connected browser only disconnects. Not waited for: a wedged Chromium never answers it, and every later close
            // would wait with it instead of reaching the kill below.
            void attached
                .newBrowserCDPSession()
                .then((cdp) => cdp.send("Browser.close"))
                // a browser already gone has nothing left to flush
                .catch(() => undefined);
            const graceful = await exited(child, CLOSE_TIMEOUT_MS);
            if (!graceful) {
                child.kill("SIGKILL");
            }
            log({ pid: child.pid, graceful, openMs: Date.now() - openedAt, failures: failures.summary() }, "owner browser: closed");
        })();
        return closing;
    };
    return { context, endpoint, close };
};
