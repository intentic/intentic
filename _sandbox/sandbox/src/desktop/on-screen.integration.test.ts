import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { packageRoot } from "@intentic/constants/node";
import { statePath } from "../state-paths.js";
import { ON_SCREEN_BROWSER, onScreenGuidance } from "./on-screen.js";
import { desktopRouter } from "./desktop-tools.js";
import { z } from "zod";

const SCRIPT = join(packageRoot(import.meta.url), "bin", "on-screen");
const dir = mkdtempSync(join(tmpdir(), "on-screen-test-"));
const socket = join(dir, "wayland-0");
const script = join(dir, "on-screen");
// A render node as the host passes one: a character device the caller can open (/dev/null stands in for it).
const dri = join(dir, "dri");
mkdirSync(dri);
symlinkSync("/dev/null", join(dri, "renderD128"));
symlinkSync("/dev/null", join(dri, "card0"));
const noDri = join(dir, "no-dri");
mkdirSync(noDri);
writeFileSync(join(noDri, "renderD128"), "a regular file is no GPU");
const noGpuScript = join(dir, "on-screen-no-gpu");
// X servers' sockets and lock files (/tmp/.X11-unix/X<n>, /tmp/.X<n>-lock), in the fixture too.
const xFiles = join(dir, "x");
const x11Sockets = join(xFiles, ".X11-unix");
mkdirSync(x11Sockets, { recursive: true });
// Exercise the installed script with a real socket in a private fixture; never borrow a live host's screen, GPU or X.
const installed = readFileSync(SCRIPT, "utf8").replaceAll("/run/intentic/screen/wayland-0", socket).replaceAll("/tmp/.X", `${xFiles}/.X`);
writeFileSync(script, installed.replaceAll("/dev/dri/", `${dri}/`));
writeFileSync(noGpuScript, installed.replaceAll("/dev/dri/", `${noDri}/`).replaceAll("/dev/dxg", join(noDri, "dxg")));
// A Windows PC's GPU: no render node, /dev/dxg (/dev/null stands in for it) with Windows' libraries mounted beside it.
const windowsScript = join(dir, "on-screen-windows");
writeFileSync(windowsScript, installed.replaceAll("/dev/dri/", `${noDri}/`).replaceAll("/dev/dxg", "/dev/null"));
const windowsLibraries = join(dir, "wsl-lib");
mkdirSync(windowsLibraries);
const gpuState = join(dir, "gpu-state");
// GTK's bookmarks, which a browser's start writes: never the real home's.
const config = join(dir, "config");
let server: Server | undefined;

const screenshotGuidance = async (): Promise<string> => {
    const response = await desktopRouter(socket).handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const { tools } = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string() })) }).parse(response?.result);
    return tools.find((entry) => entry.name === "screenshot")?.description ?? "";
};

afterAll(async () => {
    if (server !== undefined) {
        await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    rmSync(dir, { recursive: true, force: true });
});

test("the owner's screen guidance is offered only for a socket, and notices when it disappears", async () => {
    expect(onScreenGuidance(socket)).toBe("");
    expect(await screenshotGuidance()).not.toContain("on-screen <command>");
    writeFileSync(socket, "a regular file is not a screen");
    expect(onScreenGuidance(socket)).toBe("");
    rmSync(socket);
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    expect(onScreenGuidance(socket)).toBe(
        ` When the owner asks to have an app on their own screen, run \`on-screen <command>\` (\`on-screen --x11 <command>\` for one that speaks only X11); you cannot see or screenshot it there, so check it on your own desktop first. ${ON_SCREEN_BROWSER}`,
    );
    expect(ON_SCREEN_BROWSER).toContain("`on-screen --devtools` prints its DevTools port");
    expect(await screenshotGuidance()).toContain(onScreenGuidance(socket));
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    expect(onScreenGuidance(socket)).toBe("");
    expect(await screenshotGuidance()).not.toContain("on-screen <command>");
});

test("a missing mount refuses plainly even when another display was inherited", () => {
    const result = spawnSync("sh", [script, "true"], {
        env: { ...process.env, DISPLAY: ":88", WAYLAND_DISPLAY: "wayland-unrestricted" },
        encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("This sandbox can't show windows on this computer's screen: its screen socket is unavailable.");
});

test("native apps get only Wayland, a private writable runtime, literal arguments and their own exit status", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    const result = spawnSync("sh", [script, process.execPath, "-e", `
        const fs = require("node:fs");
        fs.writeFileSync(process.env.XDG_RUNTIME_DIR + "/probe", "writable");
        fs.unlinkSync(process.env.XDG_RUNTIME_DIR + "/probe");
        console.log(JSON.stringify({
            display: process.env.DISPLAY ?? null, inheritedFd: process.env.WAYLAND_SOCKET ?? null,
            wayland: process.env.WAYLAND_DISPLAY, gtk: process.env.GDK_BACKEND, qt: process.env.QT_QPA_PLATFORM,
            sdl: process.env.SDL_VIDEODRIVER, mozilla: process.env.MOZ_ENABLE_WAYLAND,
            electron: process.env.ELECTRON_OZONE_PLATFORM_HINT, session: process.env.XDG_SESSION_TYPE, runtime: process.env.XDG_RUNTIME_DIR,
            unsandboxed: process.env.ELECTRON_DISABLE_SANDBOX ?? null,
            mode: fs.statSync(process.env.XDG_RUNTIME_DIR).mode & 511, args: process.argv.slice(1)
        }));
        process.exit(17);
    `, "argument with spaces", "literal$(command)"], {
        env: { ...process.env, DISPLAY: ":88", WAYLAND_DISPLAY: "unrestricted", WAYLAND_SOCKET: "99" },
        encoding: "utf8",
    });
    expect(result.status).toBe(17);
    const output = JSON.parse(result.stdout);
    expect(output).toEqual({
        display: null, inheritedFd: null, wayland: socket, gtk: "wayland", qt: "wayland", sdl: "wayland", mozilla: "1", electron: "wayland", session: "wayland",
        runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen\./), mode: 0o700, args: ["argument with spaces", "literal$(command)"],
        unsandboxed: process.getuid?.() === 0 ? "1" : null,
    });
    expect(existsSync(output.runtime)).toBe(false);
    // Without the xwayland pack (no xwayland-satellite on the path), --x11 names the pack to ask for.
    const x11 = spawnSync("sh", [script, "--x11", "xterm"], { env: { ...process.env, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    expect(x11.status).toBe(1);
    expect(x11.stderr).toContain("that needs xwayland-satellite and Xwayland, which come with the xwayland image pack");
    expect(x11.stderr).toContain("environment propose xwayland --pack");
    expect(spawnSync("sh", [script, "--x11"], { encoding: "utf8" }).status).toBe(2);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
});

// The sandbox's software pins, as the entrypoint exports them (bin/gpu-run --software-env) on an image with lavapipe
// (the vulkan pack: trixie's Mesa names its manifest lvp_icd.json).
const LAVAPIPE = "/usr/share/vulkan/icd.d/lvp_icd.json";
const PINS = {
    LIBGL_ALWAYS_SOFTWARE: "1", GALLIUM_DRIVER: "llvmpipe", VK_DRIVER_FILES: LAVAPIPE, VK_ICD_FILENAMES: LAVAPIPE,
    INTENTIC_SOFTWARE_RENDERING: "LIBGL_ALWAYS_SOFTWARE GALLIUM_DRIVER VK_DRIVER_FILES VK_ICD_FILENAMES",
};
const PIN_NAMES = ["LIBGL_ALWAYS_SOFTWARE", "GALLIUM_DRIVER", "VK_DRIVER_FILES", "VK_ICD_FILENAMES", "INTENTIC_SOFTWARE_RENDERING"];
const rendering = (launcher: string, env: Record<string, string>, args: string[] = []) => {
    const result = spawnSync("sh", [launcher, process.execPath, "-e", `
        console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(PIN_NAMES)}.map((name) => [name, process.env[name] ?? null]))));
    `, ...args], { env: { ...process.env, INTENTIC_GPU_STATE: join(dir, "no-gpu-state"), ...PINS, ...env }, encoding: "utf8" });
    const pins: unknown = result.status === 0 ? JSON.parse(result.stdout) : {};
    return { status: result.status, stderr: result.stderr, pins };
};
const NONE = Object.fromEntries(PIN_NAMES.map((name) => [name, null]));

test("an app on the owner's screen draws on the GPU: the sandbox's software pins come off, a hand-set value stays", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    expect(rendering(script, {})).toEqual({ status: 0, stderr: "", pins: NONE });
    // Set by the project, not the sandbox: zink is not the sandbox's llvmpipe, and a name the sandbox did not pin stays.
    expect(rendering(script, { GALLIUM_DRIVER: "zink" }).pins).toEqual({ ...NONE, GALLIUM_DRIVER: "zink" });
    expect(rendering(script, { INTENTIC_SOFTWARE_RENDERING: "GALLIUM_DRIVER" }).pins)
        .toEqual({ ...NONE, LIBGL_ALWAYS_SOFTWARE: "1", VK_DRIVER_FILES: LAVAPIPE, VK_ICD_FILENAMES: LAVAPIPE });
    // Vulkan pointed at one driver by the project stays pointed there; only the sandbox's lavapipe comes off.
    const radv = "/usr/share/vulkan/icd.d/radeon_icd.json";
    expect(rendering(script, { VK_DRIVER_FILES: radv }).pins).toEqual({ ...NONE, VK_DRIVER_FILES: radv });
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
});

test("without a render node, or while GPU work is paused, the app keeps the software pins; unsafe GPU flags are refused", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    expect(rendering(noGpuScript, {})).toEqual({ status: 0, stderr: "", pins: PINS });
    writeFileSync(gpuState, "shells=on-request\npaused=the host reported a GPU reset at 12:00\n");
    const paused = rendering(script, { INTENTIC_GPU_STATE: gpuState });
    expect(paused.pins).toEqual(PINS);
    expect(paused.stderr).toContain("GPU work is paused (the host reported a GPU reset at 12:00)");
    writeFileSync(gpuState, "shells=on-request\npaused=\n");
    expect(rendering(script, { INTENTIC_GPU_STATE: gpuState }).pins).toEqual(NONE);
    const unsafe = rendering(script, {}, ["--ignore-gpu-blocklist"]);
    expect(unsafe.status).toBe(64);
    expect(unsafe.stderr).toContain("refusing --ignore-gpu-blocklist");
    // On the CPU the flag cannot hang the owner's GPU, so it is the app's business.
    expect(rendering(noGpuScript, {}, ["--ignore-gpu-blocklist"]).status).toBe(0);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
});

test("on Windows the app draws through Mesa's D3D12 driver with Windows' libraries, and the CPU's Vulkan keeps its pin", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
    const windows = { INTENTIC_GPU_LIBRARY_PATH: windowsLibraries };
    const drawn = { ...NONE, GALLIUM_DRIVER: "d3d12", VK_DRIVER_FILES: LAVAPIPE, VK_ICD_FILENAMES: LAVAPIPE };
    expect(rendering(windowsScript, windows)).toEqual({ status: 0, stderr: "", pins: drawn });
    expect(rendering(windowsScript, { ...windows, GALLIUM_DRIVER: "zink" }).pins).toEqual({ ...drawn, GALLIUM_DRIVER: "zink" });
    const libraries = spawnSync("sh", [windowsScript, process.execPath, "-e", "console.log(process.env.LD_LIBRARY_PATH)"], {
        env: { ...process.env, INTENTIC_GPU_STATE: join(dir, "no-gpu-state"), LD_LIBRARY_PATH: "/project/lib", ...windows }, encoding: "utf8",
    });
    expect(libraries.stdout.trim()).toBe(`${windowsLibraries}:/project/lib`);
    // The device without its libraries is a sandbox whose owner gave it no GPU; paused or unsafe is as anywhere else.
    expect(rendering(windowsScript, { INTENTIC_GPU_LIBRARY_PATH: join(dir, "none") }).pins).toEqual(PINS);
    writeFileSync(gpuState, "paused=the host reported a GPU reset at 12:00\n");
    expect(rendering(windowsScript, { ...windows, INTENTIC_GPU_STATE: gpuState }).pins).toEqual(PINS);
    expect(rendering(windowsScript, windows, ["--ignore-gpu-blocklist"]).status).toBe(64);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
});

// A browser on the owner's screen the sandbox's agent can drive (2026-12-07): its own profile under the workspace's
// browser profiles, a DevTools port Chromium picks, Wayland, and `--devtools` saying where that port is.
describe("a Chromium-family browser on the owner's screen", () => {
    const workspace = join(dir, "workspace");
    const profiles = statePath(workspace, ".intentic/local/browser/");
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    // A browser that says what it was given, one argument a line.
    const fakeBrowser = (name: string): string => {
        const path = join(bin, name);
        writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
        chmodSync(path, 0o755);
        return path;
    };
    const run = (args: string[], env: Record<string, string> = {}) => {
        const result = spawnSync("sh", [script, ...args], {
            env: { ...process.env, WORKSPACE_ROOT: workspace, XDG_CONFIG_HOME: config, INTENTIC_GPU_STATE: join(dir, "no-gpu-state"), ...env },
            encoding: "utf8",
        });
        return { status: result.status, stderr: result.stderr, args: result.stdout.split("\n").filter((line) => line !== "") };
    };
    // As root on-screen turns Chromium's own sandbox off, and with it the bar warning that the flag is unsupported.
    const root = process.getuid?.() === 0 ? ["--no-sandbox", "--test-type"] : [];

    beforeAll(async () => {
        server = createServer();
        await new Promise<void>((resolve) => server?.listen(socket, resolve));
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server?.close(() => resolve()));
        server = undefined;
    });

    test("gets a profile of its own, a DevTools port Chromium picks and Wayland, before the caller's own arguments", () => {
        const chromium = fakeBrowser("chromium");
        expect(run([chromium, "https://example.com"])).toEqual({
            status: 0,
            stderr: "",
            args: [
                "--no-first-run",
                "--no-default-browser-check",
                `--user-data-dir=${profiles}/_on-screen-chromium`,
                "--remote-debugging-port=0",
                "--ozone-platform=wayland",
                ...root,
                "https://example.com",
            ],
        });
        expect(existsSync(join(profiles, "_on-screen-chromium"))).toBe(true);
        // Each family keeps its own profile; Playwright's `chrome` is Chromium's.
        expect(run([fakeBrowser("google-chrome-stable")]).args).toContain(`--user-data-dir=${profiles}/_on-screen-google-chrome`);
        expect(run([fakeBrowser("brave-browser")]).args).toContain(`--user-data-dir=${profiles}/_on-screen-brave`);
        expect(run([fakeBrowser("microsoft-edge")]).args).toContain(`--user-data-dir=${profiles}/_on-screen-microsoft-edge`);
        expect(run([fakeBrowser("chrome")]).args).toContain(`--user-data-dir=${profiles}/_on-screen-chromium`);
    });

    test("a flag the caller passed for the profile, the port, the platform or the sandbox is left as given", () => {
        const chromium = fakeBrowser("chromium");
        const given = ["--user-data-dir=/tmp/mine", "--remote-debugging-port=9333", "--ozone-platform=x11", "--no-sandbox"];
        expect(run([chromium, ...given]).args).toEqual(["--no-first-run", "--no-default-browser-check", ...given]);
        expect(run([chromium, "--remote-debugging-pipe"]).args).not.toContain("--remote-debugging-port=0");
        // A caller's own --test-type is not given twice.
        expect(run([chromium, "--test-type"]).args.filter((arg) => arg === "--test-type")).toEqual(["--test-type"]);
    });

    test("an app that is not a Chromium-family browser gets none of it", () => {
        expect(run([fakeBrowser("firefox"), "--new-window"]).args).toEqual(["--new-window"]);
        expect(run([fakeBrowser("my-chromium-fork")]).args).toEqual([]);
    });

    test("`chromium` with none installed by that name is the sandbox's own, Playwright's", () => {
        const playwright = join(dir, "ms-playwright");
        const chrome = join(playwright, "chromium-1200/chrome-linux/chrome");
        mkdirSync(join(playwright, "chromium-1200/chrome-linux"), { recursive: true });
        writeFileSync(chrome, `#!/bin/sh\necho "$0"\nprintf '%s\\n' "$@"\n`);
        chmodSync(chrome, 0o755);
        const own = run(["chromium", "about:blank"], { PATH: `/usr/bin:/bin`, PLAYWRIGHT_BROWSERS_PATH: playwright });
        expect(own.args[0]).toBe(chrome);
        expect(own.args).toContain(`--user-data-dir=${profiles}/_on-screen-chromium`);
        expect(own.args.at(-1)).toBe("about:blank");
        // Chrome for Testing's bar saying it is only for automated testing is taken off it, and off no other browser.
        expect(own.args).toContain("--disable-infobars");
        expect(run([fakeBrowser("chromium")]).args).not.toContain("--disable-infobars");
        // Started by its path too, as the launcher starts the sandbox's own browser (screen-apps.ts), and as given.
        expect(run([chrome, "https://example.com"]).args.slice(1)).toEqual([
            "--no-first-run",
            "--no-default-browser-check",
            `--user-data-dir=${profiles}/_on-screen-chromium`,
            "--remote-debugging-port=0",
            "--ozone-platform=wayland",
            ...root,
            "--disable-infobars",
            "https://example.com",
        ]);
        expect(run([chrome, "--disable-infobars"]).args.filter((arg) => arg === "--disable-infobars")).toEqual(["--disable-infobars"]);
    });

    test("the GPU's unsafe flags are still refused for a browser", () => {
        const refused = run([fakeBrowser("chromium"), "--ignore-gpu-blocklist"]);
        expect(refused.status).toBe(64);
        expect(refused.stderr).toContain("refusing --ignore-gpu-blocklist");
    });

    test("--devtools prints each running browser's port, and says plainly when none runs", () => {
        rmSync(profiles, { recursive: true, force: true });
        const none = run(["--devtools"]);
        expect(none.status).toBe(1);
        expect(none.stderr).toContain("No browser this sandbox started on the owner's screen is running.");
        // A running one holds its profile's lock (a link to <host>-<pid>); one that ended left its port file behind.
        const running = join(profiles, "_on-screen-chromium");
        mkdirSync(running, { recursive: true });
        writeFileSync(join(running, "DevToolsActivePort"), "41234\n/devtools/browser/0b1c\n");
        symlinkSync(`sandbox-host-${String(process.pid)}`, join(running, "SingletonLock"));
        const ended = join(profiles, "_on-screen-brave");
        mkdirSync(ended, { recursive: true });
        writeFileSync(join(ended, "DevToolsActivePort"), "41300\n/devtools/browser/9f\n");
        symlinkSync("sandbox-host-2147483646", join(ended, "SingletonLock"));
        expect(run(["--devtools"])).toEqual({ status: 0, stderr: "", args: ["chromium 127.0.0.1:41234"] });
        // Said without the screen as well: the port is the sandbox's, whether or not it may draw right now.
        const noScreen = join(dir, "on-screen-no-screen");
        writeFileSync(noScreen, installed.replaceAll(socket, join(dir, "no-screen/wayland-0")));
        expect(spawnSync("sh", [noScreen, "--devtools"], { env: { ...process.env, WORKSPACE_ROOT: workspace }, encoding: "utf8" }).stdout).toBe(
            "chromium 127.0.0.1:41234\n",
        );
    });
});

// The browser on the owner's screen keeps its files in the workspace (2026-12-08): downloads in Downloads, which a
// repository at the workspace root never sees, the file chooser opening on the workspace with both in its sidebar, set
// in the profile's Preferences only while no browser holds it, and merged into what Chromium wrote there.
describe("a browser on the owner's screen keeps its files in the workspace", () => {
    const workspace = join(dir, "files-workspace");
    const downloads = join(workspace, "Downloads");
    const profile = join(statePath(workspace, ".intentic/local/browser/"), "_on-screen-chromium");
    const preferences = join(profile, "Default/Preferences");
    const bookmarks = join(dir, "files-config/gtk-3.0/bookmarks");
    const chromium = join(dir, "files-bin/chromium");
    mkdirSync(dirname(chromium), { recursive: true });
    writeFileSync(chromium, `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
    chmodSync(chromium, 0o755);
    const run = (args: string[] = []) => {
        const result = spawnSync("sh", [script, chromium, ...args], {
            env: { ...process.env, WORKSPACE_ROOT: workspace, XDG_CONFIG_HOME: join(dir, "files-config"), INTENTIC_GPU_STATE: join(dir, "no-gpu-state") },
            encoding: "utf8",
        });
        return { status: result.status, stderr: result.stderr, args: result.stdout.split("\n").filter((line) => line !== "") };
    };
    const prefs = (): string => readFileSync(preferences, "utf8");
    const FOLDERS = {
        download: { default_directory: downloads, prompt_for_download: false },
        savefile: { default_directory: downloads },
        selectfile: { last_directory: workspace },
    };

    beforeAll(async () => {
        mkdirSync(workspace, { recursive: true });
        server = createServer();
        await new Promise<void>((resolve) => server?.listen(socket, resolve));
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server?.close(() => resolve()));
        server = undefined;
    });

    test("a first start saves downloads to the workspace's Downloads without asking, and the file chooser opens on the workspace", () => {
        expect(run(["https://example.com"])).toMatchObject({ status: 0, stderr: "" });
        expect(JSON.parse(prefs())).toEqual(FOLDERS);
        expect(readFileSync(join(downloads, ".gitignore"), "utf8")).toBe("*\n");
        expect(readFileSync(bookmarks, "utf8")).toBe(`file://${workspace} Workspace\nfile://${downloads} Downloads\n`);
        // Said once however often it starts.
        run();
        expect(readFileSync(bookmarks, "utf8")).toBe(`file://${workspace} Workspace\nfile://${downloads} Downloads\n`);
    });

    test("a repository at the workspace root never picks a download up", () => {
        run();
        expect(spawnSync("git", ["init", "-q", workspace]).status).toBe(0);
        writeFileSync(join(downloads, "report.pdf"), "%PDF");
        writeFileSync(join(workspace, "notes.md"), "kept");
        const status = spawnSync("git", ["-C", workspace, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
        const untracked = status.stdout.split("\n");
        expect(untracked).toContain("?? notes.md");
        expect(untracked.filter((line) => line.includes("Downloads"))).toEqual([]);
    });

    test("what Chromium wrote is kept, the folders are set again, and the owner's own bookmarks stay first", () => {
        mkdirSync(dirname(preferences), { recursive: true });
        writeFileSync(preferences, JSON.stringify({
            profile: { name: "Owner", exit_type: "Normal" },
            download: { directory_upgrade: true, default_directory: "/root/Downloads", prompt_for_download: true },
            savefile: "not a section",
            browser: { window_placement: { maximized: true } },
        }));
        writeFileSync(bookmarks, "file:///srv/photos Photos");
        expect(run().status).toBe(0);
        expect(JSON.parse(prefs())).toEqual({
            profile: { name: "Owner", exit_type: "Normal" },
            download: { directory_upgrade: true, ...FOLDERS.download },
            savefile: FOLDERS.savefile,
            selectfile: FOLDERS.selectfile,
            browser: { window_placement: { maximized: true } },
        });
        expect(readFileSync(bookmarks, "utf8")).toBe(`file:///srv/photos Photos\nfile://${workspace} Workspace\nfile://${downloads} Downloads\n`);
    });

    test("a profile a browser holds, a Preferences that is not JSON, and a caller's own profile are left alone, and the browser starts", () => {
        // Running: the profile's lock names a live pid, and that browser will write its own Preferences as it ends.
        writeFileSync(preferences, '{"download":{"default_directory":"/elsewhere"}}');
        symlinkSync(`sandbox-host-${String(process.pid)}`, join(profile, "SingletonLock"));
        expect(run(["https://example.com/tab"]).args.at(-1)).toBe("https://example.com/tab");
        expect(prefs()).toBe('{"download":{"default_directory":"/elsewhere"}}');
        rmSync(join(profile, "SingletonLock"));
        // A lock left by a browser that ended holds nothing.
        symlinkSync("sandbox-host-2147483646", join(profile, "SingletonLock"));
        run();
        expect(JSON.parse(prefs())).toEqual(FOLDERS);
        rmSync(join(profile, "SingletonLock"));
        writeFileSync(preferences, "{ torn");
        const torn = run(["https://example.com/"]);
        expect(torn.status).toBe(0);
        expect(torn.args.at(-1)).toBe("https://example.com/");
        expect(torn.stderr).toContain("is not the JSON object Chromium writes, so it is left as it is");
        expect(prefs()).toBe("{ torn");
        const mine = join(dir, "files-mine");
        expect(run([`--user-data-dir=${mine}`]).status).toBe(0);
        expect(existsSync(mine)).toBe(false);
        // A Downloads whose .gitignore the owner took away is not given one back.
        rmSync(join(downloads, ".gitignore"));
        run();
        expect(existsSync(join(downloads, ".gitignore"))).toBe(false);
    });
});

// An X11-only app on the owner's screen (2026-12-07): an X display of its own, served by xwayland-satellite on the
// sandbox's screen socket and nothing else, stopped when the app ends. The satellite here says what it was started with
// and keeps its display's socket while it runs, as the real one does (checked against a headless sway, 2026-12-07).
describe("an X11-only app on the owner's screen", () => {
    const bin = join(dir, "x11-bin");
    mkdirSync(bin, { recursive: true });
    const records = join(dir, "satellite");
    mkdirSync(records, { recursive: true });
    const write = (name: string, body: string): void => {
        writeFileSync(join(bin, name), body);
        chmodSync(join(bin, name), 0o755);
    };
    // FAKE_SATELLITE=taken refuses the display FAKE_TAKEN as Xwayland does when another server holds it; =broken dies as
    // satellite does when it reaches no compositor.
    write(
        "xwayland-satellite",
        `#!/bin/sh
n=\${1#:}
printf '%s\\n' "args=$*" "wayland=\${WAYLAND_DISPLAY-}" "display=\${DISPLAY-unset}" "socket=\${WAYLAND_SOCKET-unset}" \\
    "runtime=$XDG_RUNTIME_DIR" "vulkan=\${VK_DRIVER_FILES-unset}" "log=\${RUST_LOG-}" > "${records}/$n"
case "\${FAKE_SATELLITE:-ready}:$1" in
    taken:"\${FAKE_TAKEN:-}")
        echo " 2026-12-07T18:27:04.873Z INFO  xwayland_process   > _XSERVTransMakeAllCOTSServerListeners: server already running" >&2
        exit 1 ;;
    broken:*)
        echo "thread 'main' panicked at src/server/mod.rs:505:42:" >&2
        echo "called \\\`Result::unwrap()\\\` on an \\\`Err\\\` value: NoCompositor" >&2
        exit 101 ;;
esac
: > "${x11Sockets}/X$n"
trap 'rm -f "${x11Sockets}/X$n"; exit 0' TERM
echo " 2026-12-07T18:26:35.031Z INFO  xwayland_satellite         > Connected to Xwayland on :$n" >&2
while :; do sleep 1 & wait $!; done
`,
    );
    write("Xwayland", "#!/bin/sh\nexit 0\n");
    write("chromium", `#!/bin/sh\nprintf '%s\\n' "$@"\n`);
    const PATH = `${bin}:${process.env["PATH"] ?? ""}`;
    const app = [process.execPath, "-e", `
        const fs = require("node:fs");
        console.log(JSON.stringify({
            display: process.env.DISPLAY ?? null, wayland: process.env.WAYLAND_DISPLAY ?? null,
            inheritedFd: process.env.WAYLAND_SOCKET ?? null, gtk: process.env.GDK_BACKEND, qt: process.env.QT_QPA_PLATFORM,
            sdl: process.env.SDL_VIDEODRIVER, electron: process.env.ELECTRON_OZONE_PLATFORM_HINT, session: process.env.XDG_SESSION_TYPE,
            mozilla: process.env.MOZ_ENABLE_WAYLAND ?? null, runtime: process.env.XDG_RUNTIME_DIR,
            vulkan: process.env.VK_DRIVER_FILES ?? null,
            served: fs.existsSync(${JSON.stringify(x11Sockets)} + "/X" + process.env.DISPLAY.slice(1)),
        }));
        process.exit(17);
    `];
    const run = (env: Record<string, string> = {}, args: string[] = app) => {
        const result = spawnSync("sh", [script, "--x11", ...args], {
            env: {
                ...process.env, ...PINS, PATH, XDG_CONFIG_HOME: config, INTENTIC_GPU_STATE: join(dir, "no-gpu-state"), DISPLAY: ":88",
                WAYLAND_DISPLAY: "unrestricted", WAYLAND_SOCKET: "99", MOZ_ENABLE_WAYLAND: "1", ...env,
            },
            encoding: "utf8",
            timeout: 30_000,
        });
        return { status: result.status, stderr: result.stderr, stdout: result.stdout };
    };
    const started = (display: number): Record<string, string> =>
        Object.fromEntries(
            readFileSync(join(records, String(display)), "utf8").trim().split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
        );
    const leftovers = (): string[] => [...readdirSync(x11Sockets), ...readdirSync(xFiles).filter((name) => name.endsWith("-lock"))];

    beforeAll(async () => {
        server = createServer();
        await new Promise<void>((resolve) => server?.listen(socket, resolve));
    });
    afterEach(() => {
        rmSync(records, { recursive: true, force: true });
        mkdirSync(records);
        for (const name of leftovers()) {
            rmSync(join(name.endsWith("-lock") ? xFiles : x11Sockets, name));
        }
    });
    afterAll(async () => {
        await new Promise<void>((resolve) => server?.close(() => resolve()));
        server = undefined;
    });

    test("gets a display of its own and no Wayland socket, with the GPU released, until it ends", () => {
        const result = run();
        expect(result.stderr).toBe("");
        expect(result.status).toBe(17);
        const output = JSON.parse(result.stdout);
        expect(output).toEqual({
            display: ":200", wayland: null, inheritedFd: null, gtk: "x11", qt: "xcb", sdl: "x11", electron: "x11", session: "x11", mozilla: null,
            runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen\./), vulkan: null, served: true,
        });
        // Satellite reaches the sandbox's screen socket and nothing else, from a runtime directory of its own.
        const satellite = started(200);
        expect(satellite).toEqual({
            args: ":200", wayland: socket, display: "unset", socket: "unset", runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen-x11\./),
            vulkan: "unset", log: "info",
        });
        // Stopped with the app: its display's socket is gone, and both runtime directories with it.
        expect(leftovers()).toEqual([]);
        expect(existsSync(satellite["runtime"] ?? "")).toBe(false);
        expect(existsSync(output.runtime)).toBe(false);
    });

    test("skips a display another X server holds, and one taken between the look and the start", () => {
        writeFileSync(join(x11Sockets, "X200"), "");
        writeFileSync(join(xFiles, ".X201-lock"), "      4242\n");
        expect(JSON.parse(run().stdout).display).toBe(":202");
        rmSync(join(x11Sockets, "X200"));
        rmSync(join(xFiles, ".X201-lock"));
        const raced = run({ FAKE_SATELLITE: "taken", FAKE_TAKEN: ":200" });
        expect(raced.status).toBe(17);
        expect(JSON.parse(raced.stdout).display).toBe(":201");
        expect(leftovers()).toEqual([]);
    });

    test("a satellite that cannot reach the screen is reported in its own words, and the app never starts", () => {
        const result = run({ FAKE_SATELLITE: "broken" });
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("this app's X display did not come up on this computer's screen");
        expect(result.stderr).toContain("NoCompositor");
        expect(leftovers()).toEqual([]);
    });

    test("keeps the GPU's refusals, and a browser is told to draw through X", () => {
        const refused = run({}, [join(bin, "chromium"), "--disable-gpu-sandbox"]);
        expect(refused.status).toBe(64);
        expect(refused.stderr).toContain("refusing --disable-gpu-sandbox");
        const browser = run({ WORKSPACE_ROOT: join(dir, "x11-workspace") }, [join(bin, "chromium")]);
        expect(browser.status).toBe(0);
        expect(browser.stdout.split("\n")).toContain("--ozone-platform=x11");
        expect(browser.stdout.split("\n")).not.toContain("--ozone-platform=wayland");
    });
});
