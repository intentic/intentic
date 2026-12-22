import { sleep } from "@intentic/base/async";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { processesWithArg, readStat } from "./proc.js";

// The workload's side of a run: an X display of its own, exactly the picture's size, and a headful Chromium in kiosk mode
// filling it, as castd's screen is its window in a sandbox.
//
// One display and one Chromium at a time: this machine is shared.

// A picture's size in pixels.
export interface Size {
    readonly width: number;
    readonly height: number;
}

export interface StageOptions {
    readonly size: Size;
    readonly chromium: string;
    // Start Xvfb with its framebuffer in a file, for the display probe (framebuffer.ts).
    readonly framebuffer: boolean;
}

export interface Stage {
    readonly display: { readonly name: string } & Size;
    readonly xvfbPid: number;
    readonly chromiumPid: number | undefined;
    // The XWD file Xvfb keeps its screen in, when started with one.
    readonly framebuffer: string | undefined;
    readonly show: (url: string) => Promise<void>;
    readonly close: () => Promise<void>;
}

// Above the daemon's own range (:99-:160) and the agent desktop's, so a run never takes a display a sandbox uses.
const FIRST_DISPLAY = 200;
const LAST_DISPLAY = 260;

const freeDisplay = (): number => {
    for (let number = FIRST_DISPLAY; number <= LAST_DISPLAY; number++) {
        if (!existsSync(`/tmp/.X11-unix/X${number}`) && !existsSync(`/tmp/.X${number}-lock`)) {
            return number;
        }
    }
    throw new Error(`no free X display between :${FIRST_DISPLAY} and :${LAST_DISPLAY}`);
};


const waitFor = async (what: string, ready: () => boolean, timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
        if (Date.now() > deadline) {
            throw new Error(`${what} did not come up within ${timeoutMs} ms`);
        }
        await sleep(50);
    }
};

// Chromium's flags as the owner's window is launched with (owner-browser.ts's ownerBrowserArgs), less the profile's
// own settings, which change nothing the stream sees.
const BASE_ARGS = ["--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled", "--disable-infobars", "--no-first-run", "--no-default-browser-check"];

export const startStage = async (options: StageOptions): Promise<Stage> => {
    const number = freeDisplay();
    const display = { name: `:${number}`, width: options.size.width, height: options.size.height };
    const scratch = mkdtempSync(join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "castbench-"));
    const profile = join(scratch, "profile");
    const fbdir = options.framebuffer ? join(scratch, "fb") : undefined;
    if (fbdir !== undefined) {
        mkdirSync(fbdir);
    }
    // The daemon's own Xvfb line (display.ts), plus -fbdir for the probe: the framebuffer is then a mapped file rather
    // than anonymous memory, which changes where the pixels live and nothing about drawing them.
    const xvfb: ChildProcess = spawn(
        "Xvfb",
        [display.name, "-screen", "0", `${display.width}x${display.height}x24`, "-nolisten", "tcp", "-ac", ...(fbdir === undefined ? [] : ["-fbdir", fbdir])],
        { stdio: "ignore" },
    );
    // SIGTERM lets Xvfb remove its socket and lock file; one that ignores it is killed, and the two files it leaves are
    // removed here, or every later run would find the display taken.
    const stopXvfb = async (): Promise<void> => {
        xvfb.kill("SIGTERM");
        await waitFor("Xvfb's exit", () => xvfb.exitCode !== null || xvfb.signalCode !== null, 3000).catch(() => xvfb.kill("SIGKILL"));
        rmSync(`/tmp/.X11-unix/X${number}`, { force: true });
        rmSync(`/tmp/.X${number}-lock`, { force: true });
        rmSync(scratch, { recursive: true, force: true });
    };
    try {
        await waitFor(`Xvfb on ${display.name}`, () => existsSync(`/tmp/.X11-unix/X${number}`), 10_000);
        const context = await chromium.launchPersistentContext(profile, {
            headless: false,
            executablePath: options.chromium,
            viewport: null,
            // Playwright's automation infobar would sit between the toolbar and the page, a strip no sandbox window has.
            ignoreDefaultArgs: ["--enable-automation"],
            env: { ...process.env, DISPLAY: display.name },
            args: [...BASE_ARGS, "--kiosk", "--window-position=0,0", `--window-size=${display.width},${display.height}`],
        });
        const page = context.pages()[0] ?? (await context.newPage());
        await page.goto("about:blank");
        const chromiumPid = processesWithArg("chrome", profile).find((pid) => readStat(pid)?.ppid === process.pid);
        return {
            display,
            xvfbPid: xvfb.pid ?? 0,
            chromiumPid,
            framebuffer: fbdir === undefined ? undefined : join(fbdir, "Xvfb_screen0"),
            show: async (url) => {
                await page.goto(url);
                await page.waitForFunction(() => document.documentElement.dataset["ready"] === "1");
                await page.bringToFront();
                // Fonts, layout and the first frames of an animation settle before anyone connects.
                await sleep(1000);
            },
            close: async () => {
                // allow(silent-catch): a browser that already exited is closed; Xvfb is stopped next either way.
                await context.close().catch(() => undefined);
                await stopXvfb();
            },
        };
    } catch (error) {
        await stopXvfb();
        throw error;
    }
};
