import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

/* WHAT THE SCREEN BENCHMARK LOOKS AT: a screen, and on it one real browser window with a page that answers presses in every
   way a program does (stage.html). The screen is the one this runs on (`here`), Intentic OS's own sway without a monitor,
   or the sandbox's kind of X display. */

export type Kind = "here" | "sway" | "x11";

export interface Size {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
}

export interface Stage {
    readonly kind: Kind;
    /** What the desktop's programs run with. */
    readonly env: NodeJS.ProcessEnv;
    /** Runs a line of the page's. */
    readonly page: (line: string) => Promise<unknown>;
    /** The compositor or X server it runs on, where it was started for this. */
    readonly server: number | undefined;
    readonly close: () => Promise<void>;
}

const TargetsSchema = z.array(z.object({ type: z.string(), webSocketDebuggerUrl: z.string() }));
const AnswerSchema = z.object({ id: z.number(), result: z.object({ result: z.object({ value: z.unknown().optional() }).optional() }).optional() });

// Waits for what `read` answers once it is there.
const within = async <T>(what: string, ms: number, read: () => Promise<T | undefined> | T | undefined): Promise<T> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const found = await read();
        if (found !== undefined) {
            return found;
        }
        await sleep(50);
    }
    throw new Error(`${what} did not come within ${ms / 1000} s`);
};

const swayConfig = (screens: readonly Size[]): string => {
    let left = 0;
    const lines = screens.map(({ width, height, scale }, at) => {
        const line = `output HEADLESS-${at + 1} resolution ${width}x${height} position ${left} 0 scale ${scale}`;
        left += Math.round(width / scale);
        return line;
    });
    return ["output * bg #090c15 solid_color", ...lines, "default_border none", "default_floating_border none", "xwayland disable", "focus_on_window_activation focus"].join("\n");
};

const startSway = async (sway: string, screens: readonly Size[], room: string): Promise<{ env: NodeJS.ProcessEnv; child: ChildProcess }> => {
    const runtime = join(room, "run");
    mkdirSync(runtime, { mode: 0o700 });
    writeFileSync(join(room, "sway.conf"), `${swayConfig(screens)}\n`);
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        XDG_RUNTIME_DIR: runtime,
        WLR_BACKENDS: "headless",
        WLR_LIBINPUT_NO_DEVICES: "1",
        WLR_HEADLESS_OUTPUTS: String(screens.length),
        WLR_RENDERER: process.env["WLR_RENDERER"] ?? "pixman",
        WLR_RENDERER_ALLOW_SOFTWARE: "1",
    };
    delete env["DISPLAY"];
    delete env["WAYLAND_DISPLAY"];
    const child = spawn(sway, ["--config", join(room, "sway.conf")], { env, stdio: "ignore" });
    const named = (start: string) => () => readdirSync(runtime).find((name) => name.startsWith(start) && !name.endsWith(".lock"));
    const socket = await within("sway's control socket", 10_000, named("sway-ipc."));
    const wayland = await within("sway's own socket", 10_000, named("wayland-"));
    return { env: { ...env, SWAYSOCK: join(runtime, socket), WAYLAND_DISPLAY: wayland, XDG_SESSION_TYPE: "wayland" }, child };
};

const startX11 = async ({ width, height }: Size): Promise<{ env: NodeJS.ProcessEnv; child: ChildProcess }> => {
    const number = await within("a free X display", 1_000, () => Array.from({ length: 60 }, (_, at) => 300 + at).find((one) => !existsSync(`/tmp/.X11-unix/X${one}`)));
    const env: NodeJS.ProcessEnv = { ...process.env, DISPLAY: `:${number}`, XDG_SESSION_TYPE: "x11" };
    delete env["WAYLAND_DISPLAY"];
    delete env["SWAYSOCK"];
    const child = spawn("Xvfb", [`:${number}`, "-screen", "0", `${width}x${height}x24`, "-nolisten", "tcp"], { env, stdio: "ignore" });
    await within("the X display", 10_000, () => (existsSync(`/tmp/.X11-unix/X${number}`) ? true : undefined));
    spawn("openbox", [], { env, stdio: "ignore" }).on("error", () => undefined).unref();
    return { env, child };
};

const browserHere = (): string => {
    const kept = join(homedir(), ".cache/ms-playwright");
    const held = existsSync(kept) ? readdirSync(kept).filter((name) => /^chromium-\d+$/.test(name)).sort() : [];
    const found = held.toReversed().flatMap((name) => ["chrome-linux64/chrome", "chrome-linux/chrome"].map((end) => join(kept, name, end))).find(existsSync);
    return process.env["PERF_BROWSER"] ?? found ?? "chromium";
};

// One line of the page's run over the browser's debugging socket.
const talkTo = async (port: number): Promise<{ page: Stage["page"]; close: () => void }> => {
    const url = await within("the browser's page", 30_000, async () => {
        // not listening yet
        const answer = await fetch(`http://127.0.0.1:${port}/json`).catch(() => undefined);
        return answer === undefined ? undefined : TargetsSchema.parse(await answer.json()).find(({ type }) => type === "page")?.webSocketDebuggerUrl;
    });
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve);
        socket.addEventListener("error", reject);
    });
    const waiting = new Map<number, (value: unknown) => void>();
    let last = 0;
    socket.addEventListener("message", ({ data }) => {
        const heard = AnswerSchema.safeParse(JSON.parse(String(data)));
        if (heard.success) {
            waiting.get(heard.data.id)?.(heard.data.result?.result?.value);
            waiting.delete(heard.data.id);
        }
    });
    const page = async (line: string): Promise<unknown> => {
        last += 1;
        const id = last;
        return await new Promise((resolve) => {
            waiting.set(id, resolve);
            socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: line, returnByValue: true, awaitPromise: true } }));
        });
    };
    return { page, close: () => socket.close() };
};

/** `asApp` false: the page fills the first screen, in a window that does not go by a browser's name. A screen with a browser
    on it is left out of what is kept of the last minutes. */
export const openStage = async (kind: Kind, sway: string, screens: readonly Size[], asApp = true): Promise<Stage> => {
    const room = mkdtempSync(join(tmpdir(), "perf-screen-"));
    const first = screens[0] ?? { width: 1920, height: 1080, scale: 1 };
    const screen = kind === "sway" ? await startSway(sway, screens, room) : kind === "x11" ? await startX11(first) : { env: process.env, child: undefined };
    const port = 20_000 + (process.pid % 20_000);
    const file = `file://${join(import.meta.dirname, "stage.html")}`;
    const browser = spawn(
        browserHere(),
        [
            `--user-data-dir=${join(room, "profile")}`,
            `--remote-debugging-port=${port}`,
            ...(asApp ? [`--app=${file}`] : ["--kiosk", file]),
            `--ozone-platform=${screen.env["WAYLAND_DISPLAY"] === undefined ? "x11" : "wayland"}`,
            `--window-size=${Math.round(first.width / first.scale)},${Math.round(first.height / first.scale)}`,
            "--window-position=0,0",
            "--no-sandbox",
            "--no-first-run",
            "--no-default-browser-check",
            "--hide-scrollbars",
            "--disable-features=Translate",
            "--password-store=basic",
        ],
        { env: { ...screen.env, CHROME_DESKTOP: "stage.desktop" }, stdio: "ignore" },
    );
    const { page, close } = await talkTo(port);
    await within("the page", 20_000, async () => ((await page("document.readyState === 'complete' && innerWidth > 200")) === true ? true : undefined));
    // its first picture, and its window's place
    await sleep(1_500);
    return {
        kind,
        env: screen.env,
        page,
        server: screen.child?.pid,
        close: async () => {
            close();
            browser.kill();
            await sleep(300);
            screen.child?.kill();
            rmSync(room, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        },
    };
};
