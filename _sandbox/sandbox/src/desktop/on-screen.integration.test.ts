import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import { statePath } from "../state-paths.js";
import { onScreenGuidance } from "./on-screen.js";

/* bin/on-screen, the installed script itself, on a real socket in a private fixture: never a live host's screen, GPU or
   X server. Each launcher below is the script with its host paths pointed into the fixture. */

const dir = mkdtempSync(join(tmpdir(), "on-screen-test-"));
const socket = join(dir, "wayland-0");
const directory = (...parts: string[]): string => {
    const path = join(dir, ...parts);
    mkdirSync(path, { recursive: true });
    return path;
};
const program = (path: string, body: string): string => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    chmodSync(path, 0o755);
    return path;
};

// A render node as the host passes one: a character device the caller can open (/dev/null stands in for it).
const dri = directory("dri");
symlinkSync("/dev/null", join(dri, "renderD128"));
const noDri = directory("no-dri");
writeFileSync(join(noDri, "renderD128"), "a regular file is no GPU");
// X servers' sockets and lock files (/tmp/.X11-unix/X<n>, /tmp/.X<n>-lock), in the fixture too.
const xFiles = directory("x");
const x11Sockets = directory("x", ".X11-unix");

const installed = readFileSync(join(packageRoot(import.meta.url), "bin", "on-screen"), "utf8").replaceAll("/tmp/.X", `${xFiles}/.X`);
const launcher = (name: string, { screen = socket, nodes = dri, dxg = join(noDri, "dxg"), chips = join(dir, "no-chips"), debian = join(dir, "no-debian") } = {}): string =>
    program(
        join(dir, name),
        installed
            .replaceAll("/run/intentic/screen/wayland-0", screen)
            .replaceAll("/dev/dri/", `${nodes}/`)
            .replaceAll("/dev/dxg", dxg)
            .replaceAll("/opt/screen-vulkan/icd.d", chips)
            .replaceAll("/usr/share/vulkan/icd.d", debian),
    );
const script = launcher("on-screen");
const noGpu = launcher("on-screen-no-gpu", { nodes: noDri });
// A Windows PC's GPU: no render node, /dev/dxg (/dev/null stands in for it) with Windows' libraries mounted beside it.
const windows = launcher("on-screen-windows", { nodes: noDri, dxg: "/dev/null" });
const noScreen = launcher("on-screen-no-screen", { screen: join(dir, "no-screen/wayland-0") });

const workspace = directory("workspace");
const profiles = statePath(workspace, ".intentic/local/browser/");
const gpuState = join(dir, "gpu-state");
// Never the real workspace, GTK bookmarks or GPU state.
const BASE = { ...process.env, WORKSPACE_ROOT: workspace, XDG_CONFIG_HOME: join(dir, "config"), INTENTIC_GPU_STATE: join(dir, "no-gpu-state") };

const run = (path: string, args: readonly string[], env: Record<string, string> = {}) => {
    const { status, stdout, stderr } = spawnSync("sh", [path, ...args], { env: { ...BASE, ...env }, encoding: "utf8", timeout: 30_000 });
    return { status, stdout, stderr, lines: stdout.split("\n").filter((line) => line !== "") };
};

// A browser that says what it was given, one argument a line.
const ECHO = `#!/bin/sh\nprintf '%s\\n' "$@"\n`;
const fakeBrowser = (name: string): string => program(join(dir, "bin", name), ECHO);

let server: Server | undefined;
const stopServing = async (): Promise<void> => {
    await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
    server = undefined;
};
beforeAll(async () => {
    const listening = createServer();
    server = listening;
    await new Promise<void>((resolve) => listening.listen(socket, resolve));
});
afterAll(async () => {
    await stopServing();
    rmSync(dir, { recursive: true, force: true });
});

test("the screen is offered to an agent only while its socket is there, and refused plainly otherwise, whatever display was inherited", async () => {
    expect(await onScreenGuidance(socket)).toContain("on-screen <command>");
    expect(await onScreenGuidance(gpuState)).toBe("");
    expect(await onScreenGuidance(join(noDri, "renderD128"))).toBe("");
    const refused = run(noScreen, ["true"], { DISPLAY: ":88", WAYLAND_DISPLAY: "wayland-unrestricted" });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("its screen socket is unavailable");
});

test("native apps get only Wayland, a private writable runtime, literal arguments and their own exit status", () => {
    const app = `
        const fs = require("node:fs");
        fs.writeFileSync(process.env.XDG_RUNTIME_DIR + "/probe", "writable");
        fs.unlinkSync(process.env.XDG_RUNTIME_DIR + "/probe");
        console.log(JSON.stringify({
            display: process.env.DISPLAY ?? null, inheritedFd: process.env.WAYLAND_SOCKET ?? null, wayland: process.env.WAYLAND_DISPLAY,
            toolkits: ["GDK_BACKEND", "QT_QPA_PLATFORM", "SDL_VIDEODRIVER", "ELECTRON_OZONE_PLATFORM_HINT", "XDG_SESSION_TYPE"].map((name) => process.env[name]),
            unsandboxed: process.env.ELECTRON_DISABLE_SANDBOX ?? null, runtime: process.env.XDG_RUNTIME_DIR,
            mode: fs.statSync(process.env.XDG_RUNTIME_DIR).mode & 511, args: process.argv.slice(1)
        }));
        process.exit(17);`;
    const result = run(script, [process.execPath, "-e", app, "argument with spaces", "literal$(command)"], { DISPLAY: ":88", WAYLAND_DISPLAY: "unrestricted", WAYLAND_SOCKET: "99" });
    expect(result.status).toBe(17);
    const output = JSON.parse(result.stdout);
    expect(output).toEqual({
        display: null,
        inheritedFd: null,
        wayland: socket,
        toolkits: ["wayland", "wayland", "wayland", "wayland", "wayland"],
        unsandboxed: process.getuid?.() === 0 ? "1" : null,
        runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen\./),
        mode: 0o700,
        args: ["argument with spaces", "literal$(command)"],
    });
    expect(existsSync(output.runtime)).toBe(false);
});

// The sandbox's software pins, as the entrypoint exports them (bin/gpu-run --software-env) on an image with lavapipe.
const LAVAPIPE = "/usr/share/vulkan/icd.d/lvp_icd.json";
const RADV = "/usr/share/vulkan/icd.d/radeon_icd.json";
const PINS = {
    LIBGL_ALWAYS_SOFTWARE: "1",
    GALLIUM_DRIVER: "llvmpipe",
    VK_DRIVER_FILES: LAVAPIPE,
    VK_ICD_FILENAMES: LAVAPIPE,
    INTENTIC_SOFTWARE_RENDERING: "LIBGL_ALWAYS_SOFTWARE GALLIUM_DRIVER VK_DRIVER_FILES VK_ICD_FILENAMES",
};
const windowsLibraries = { INTENTIC_GPU_LIBRARY_PATH: directory("wsl-lib") };

describe("which GPU an app on the owner's screen draws on", () => {
    // The pins the app still finds, and whatever it was started with.
    const pinsLeft = (path: string, env: Record<string, string>, args: string[] = []) => {
        const show = `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(PINS))}.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]]))))`;
        const result = run(path, [process.execPath, "-e", show, ...args], { ...PINS, ...env });
        const pins: unknown = result.status === 0 ? JSON.parse(result.stdout) : undefined;
        return { status: result.status, stderr: result.stderr, pins };
    };
    const vulkanOnCpu = { VK_DRIVER_FILES: LAVAPIPE, VK_ICD_FILENAMES: LAVAPIPE };

    test.each<[string, string, Record<string, string>, Record<string, string>]>([
        ["the real one: the sandbox's software pins come off", script, {}, {}],
        ["a driver the project set stays", script, { GALLIUM_DRIVER: "zink", VK_DRIVER_FILES: RADV }, { GALLIUM_DRIVER: "zink", VK_DRIVER_FILES: RADV }],
        ["a name the sandbox did not pin stays", script, { INTENTIC_SOFTWARE_RENDERING: "GALLIUM_DRIVER" }, { LIBGL_ALWAYS_SOFTWARE: "1", ...vulkanOnCpu }],
        ["the CPU without a render node", noGpu, {}, PINS],
        ["on Windows, Mesa's D3D12 driver, and Vulkan on the CPU", windows, windowsLibraries, { GALLIUM_DRIVER: "d3d12", ...vulkanOnCpu }],
        ["on Windows without its libraries, the CPU", windows, { INTENTIC_GPU_LIBRARY_PATH: join(dir, "none") }, PINS],
    ])("%s", (_case, path, env, pins) => {
        expect(pinsLeft(path, env)).toEqual({ status: 0, stderr: "", pins });
    });

    // The image's Vulkan drivers for real chips (image-packs/screen-vulkan.Dockerfile), and Debian's package beside them.
    test("Vulkan's loader is told of the image's drivers on a real GPU alone, and not where Debian's package has the same ones", () => {
        const chips = directory("screen-vulkan");
        const debian = directory("debian-vulkan");
        const told = (name: string, hosts: Parameters<typeof launcher>[1], env: Record<string, string> = {}) =>
            run(launcher(name, { chips, ...hosts }), [process.execPath, "-e", "console.log(process.env.VK_ADD_DRIVER_FILES ?? 'nothing')"], env).lines;
        expect(told("vulkan", {})).toEqual([chips]);
        expect(told("vulkan", {}, { VK_ADD_DRIVER_FILES: "/project/icd.json" })).toEqual([`${chips}:/project/icd.json`]);
        expect(told("vulkan-no-gpu", { nodes: noDri })).toEqual(["nothing"]);
        expect(told("vulkan-windows", { nodes: noDri, dxg: "/dev/null" }, windowsLibraries)).toEqual(["nothing"]);
        expect(told("vulkan-core-image", { chips: join(dir, "no-chips") })).toEqual(["nothing"]);
        expect(told("vulkan-nvidia", { debian })).toEqual([chips]);
        writeFileSync(join(debian, "lvp_icd.json"), "{}");
        expect(told("vulkan-debian", { debian })).toEqual(["nothing"]);
    });

    test("the CPU while GPU work is paused, saying why", () => {
        writeFileSync(gpuState, "shells=on-request\npaused=the host reported a GPU reset at 12:00\n");
        for (const [path, env] of [[script, {}], [windows, windowsLibraries]] as const) {
            const paused = pinsLeft(path, { ...env, INTENTIC_GPU_STATE: gpuState });
            expect(paused.pins).toEqual(PINS);
            expect(paused.stderr).toContain("GPU work is paused (the host reported a GPU reset at 12:00)");
        }
        writeFileSync(gpuState, "shells=on-request\npaused=\n");
        expect(pinsLeft(script, { INTENTIC_GPU_STATE: gpuState }).pins).toEqual({});
    });

    test("flags that could hang the owner's GPU are refused on it, a browser's and an X11 app's too, and are the app's business on the CPU", () => {
        const unsafe = pinsLeft(script, {}, ["--ignore-gpu-blocklist"]);
        expect(unsafe.status).toBe(64);
        expect(unsafe.stderr).toContain("refusing --ignore-gpu-blocklist");
        expect(pinsLeft(windows, windowsLibraries, ["--disable-gpu-sandbox"]).status).toBe(64);
        expect(run(script, [fakeBrowser("chromium"), "--enable-unsafe-webgpu"]).status).toBe(64);
        expect(pinsLeft(noGpu, {}, ["--ignore-gpu-blocklist"]).status).toBe(0);
    });

    test("Windows' libraries go before the project's own", () => {
        const { stdout } = run(windows, [process.execPath, "-e", "console.log(process.env.LD_LIBRARY_PATH)"], { ...windowsLibraries, LD_LIBRARY_PATH: "/project/lib" });
        expect(stdout.trim()).toBe(`${windowsLibraries.INTENTIC_GPU_LIBRARY_PATH}:/project/lib`);
    });
});

// A browser on the owner's screen the sandbox's agent can drive: its own profile under the workspace's browser profiles,
// a DevTools port Chromium picks, Wayland, and `--devtools` saying where that port is.
describe("a Chromium-family browser on the owner's screen", () => {
    // As root on-screen turns Chromium's own sandbox off, and with it the bar warning that the flag is unsupported.
    const root = process.getuid?.() === 0 ? ["--no-sandbox", "--test-type"] : [];
    const profileOf = (family: string): string => `--user-data-dir=${profiles}/_on-screen-${family}`;
    const PLAIN = ["--no-first-run", "--no-default-browser-check"];

    test("gets a profile of its own, a DevTools port Chromium picks and Wayland, before the caller's own arguments", () => {
        const args = [...PLAIN, profileOf("chromium"), "--remote-debugging-port=0", "--ozone-platform=wayland", ...root, "https://example.com"];
        expect(run(script, [fakeBrowser("chromium"), "https://example.com"])).toMatchObject({ status: 0, stderr: "", lines: args });
        for (const [name, family] of [["google-chrome-stable", "google-chrome"], ["brave-browser", "brave"], ["microsoft-edge", "microsoft-edge"], ["chrome", "chromium"]] as const) {
            expect(run(script, [fakeBrowser(name)]).lines).toContain(profileOf(family));
        }
        // Not one of the family: started as given.
        expect(run(script, [fakeBrowser("firefox"), "--new-window"]).lines).toEqual(["--new-window"]);
        expect(run(script, [fakeBrowser("my-chromium-fork")]).lines).toEqual([]);
    });

    test("a flag the caller passed for the profile, the port, the platform or the sandbox is left as given", () => {
        const given = ["--user-data-dir=/tmp/mine", "--remote-debugging-port=9333", "--ozone-platform=x11", "--no-sandbox"];
        expect(run(script, [fakeBrowser("chromium"), ...given]).lines).toEqual([...PLAIN, ...given]);
        expect(run(script, [fakeBrowser("chromium"), "--remote-debugging-pipe"]).lines).not.toContain("--remote-debugging-port=0");
    });

    test("`chromium` with none installed by that name is the sandbox's own, Playwright's, without its testing bar", () => {
        const playwright = join(dir, "ms-playwright");
        const chrome = program(join(playwright, "chromium-1200/chrome-linux/chrome"), `#!/bin/sh\necho "$0"\nprintf '%s\\n' "$@"\n`);
        const args = [chrome, ...PLAIN, profileOf("chromium"), "--remote-debugging-port=0", "--ozone-platform=wayland", ...root, "--disable-infobars", "about:blank"];
        expect(run(script, ["chromium", "about:blank"], { PATH: "/usr/bin:/bin", PLAYWRIGHT_BROWSERS_PATH: playwright }).lines).toEqual(args);
        // Started by its path too, as the launcher starts the sandbox's own browser (screen-apps.ts).
        expect(run(script, [chrome, "about:blank"]).lines).toEqual(args);
    });

    test("--devtools prints each running browser's port, screen or no screen, and says plainly when none runs", () => {
        const env = { WORKSPACE_ROOT: directory("devtools-workspace") };
        const none = run(script, ["--devtools"], env);
        expect(none.status).toBe(1);
        expect(none.stderr).toContain("No browser this sandbox started on the owner's screen is running.");
        // A running one holds its profile's lock (a link to <host>-<pid>); one that ended left its port file behind.
        for (const [name, port, pid] of [["chromium", "41234", process.pid], ["brave", "41300", 2_147_483_646]] as const) {
            const profile = join(statePath(env.WORKSPACE_ROOT, ".intentic/local/browser/"), `_on-screen-${name}`);
            mkdirSync(profile, { recursive: true });
            writeFileSync(join(profile, "DevToolsActivePort"), `${port}\n/devtools/browser/0b1c\n`);
            symlinkSync(`sandbox-host-${String(pid)}`, join(profile, "SingletonLock"));
        }
        for (const path of [script, noScreen]) {
            expect(run(path, ["--devtools"], env)).toMatchObject({ status: 0, stderr: "", lines: ["chromium 127.0.0.1:41234"] });
        }
    });
});

// The browser on the owner's screen keeps its files in the workspace: downloads in `downloads`, which a repository at the
// workspace root never sees, the file chooser opening on the workspace with both in its sidebar, set in the profile's
// Preferences only while no browser holds it, and merged into what Chromium wrote there.
describe("a browser on the owner's screen keeps its files in the workspace", () => {
    const home = directory("files-workspace");
    const downloads = join(home, "downloads");
    const profile = join(statePath(home, ".intentic/local/browser/"), "_on-screen-chromium");
    const preferences = join(profile, "Default/Preferences");
    const bookmarks = join(dir, "files-config/gtk-3.0/bookmarks");
    const start = (args: string[] = []) => run(script, [fakeBrowser("chromium"), ...args], { WORKSPACE_ROOT: home, XDG_CONFIG_HOME: join(dir, "files-config") });
    const prefs = (): string => readFileSync(preferences, "utf8");
    const FOLDERS = {
        download: { default_directory: downloads, prompt_for_download: false },
        savefile: { default_directory: downloads },
        selectfile: { last_directory: home },
    };

    test("downloads land in the workspace's downloads, out of a repository's sight, and the file chooser opens on the workspace", () => {
        expect(start()).toMatchObject({ status: 0, stderr: "" });
        expect(JSON.parse(prefs())).toEqual(FOLDERS);
        // Said once however often it starts.
        start();
        expect(readFileSync(bookmarks, "utf8")).toBe(`file://${home} Workspace\nfile://${downloads} Downloads\n`);
        expect(spawnSync("git", ["init", "-q", home]).status).toBe(0);
        writeFileSync(join(downloads, "report.pdf"), "%PDF");
        const { stdout } = spawnSync("git", ["-C", home, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });
        expect(stdout.split("\n").filter((line) => line.includes("downloads"))).toEqual([]);
        // One whose .gitignore the owner took away is not given one back.
        rmSync(join(downloads, ".gitignore"));
        start();
        expect(existsSync(join(downloads, ".gitignore"))).toBe(false);
    });

    test("what the folder of its own held moves over, a file whose name is taken and a folder of the person's own stay", () => {
        const former = join(home, "Downloads");
        mkdirSync(former);
        writeFileSync(join(former, "mine.txt"), "mine");
        start();
        expect(readdirSync(former)).toEqual(["mine.txt"]);
        writeFileSync(join(former, ".gitignore"), "*\n");
        writeFileSync(join(former, "report.pdf"), "another");
        start();
        expect(readFileSync(join(downloads, "mine.txt"), "utf8")).toBe("mine");
        expect(readdirSync(former).toSorted()).toEqual([".gitignore", "report.pdf"]);
        rmSync(join(former, "report.pdf"));
        start();
        expect(existsSync(former)).toBe(false);
    });

    test("in the sandbox a PC came with, downloads land in the PC's own folder while it is there to write to", () => {
        const own = directory("files-home");
        const pc = join(own, "Downloads");
        const table = join(dir, "files-mounts");
        const started = (...lines: string[]): unknown => {
            writeFileSync(table, `${lines.join("\n")}\n`);
            const config = join(dir, "files-pc-config");
            expect(run(script, [fakeBrowser("chromium")], { WORKSPACE_ROOT: home, XDG_CONFIG_HOME: config, HOME: own, ON_SCREEN_MOUNTS: table })).toMatchObject({ status: 0, stderr: "" });
            return JSON.parse(prefs()).download.default_directory;
        };
        const given = "61 40 254:0 /var/home/intentic/Downloads /run/intentic/pc-downloads rw,relatime - xfs /dev/mapper/data rw";
        expect(started(given, `62 40 254:0 /var/home/intentic/Downloads ${pc} rw,relatime idmapped - xfs /dev/mapper/data rw`)).toBe(pc);
        expect(started(given, `62 40 254:0 /var/home/intentic/Downloads ${join(pc, "PC")} rw,relatime idmapped - xfs /dev/mapper/data rw`)).toBe(join(pc, "PC"));
        // Read-only, taken away while others are in the sandbox, or a mount of somebody else's.
        expect(started(given, `62 40 254:0 /var/home/intentic/Downloads ${pc} ro,relatime - xfs /dev/mapper/data rw`)).toBe(downloads);
        expect(started(given)).toBe(downloads);
        expect(started(`62 40 254:0 /disk ${pc} rw,relatime - ext4 /dev/sdb1 rw`)).toBe(downloads);
    });

    test("what Chromium wrote is kept, the folders are set again, and the owner's own bookmarks stay first", () => {
        const kept = { profile: { name: "Owner", exit_type: "Normal" }, browser: { window_placement: { maximized: true } } };
        writeFileSync(preferences, JSON.stringify({ ...kept, download: { directory_upgrade: true, default_directory: "/root/Downloads", prompt_for_download: true }, savefile: "not a section" }));
        writeFileSync(bookmarks, "file:///srv/photos Photos");
        expect(start().status).toBe(0);
        expect(JSON.parse(prefs())).toEqual({ ...kept, ...FOLDERS, download: { directory_upgrade: true, ...FOLDERS.download } });
        expect(readFileSync(bookmarks, "utf8")).toBe(`file:///srv/photos Photos\nfile://${home} Workspace\nfile://${downloads} Downloads\n`);
    });

    test("a profile a browser holds, and a Preferences that is not JSON, are left alone, and the browser starts", () => {
        const lock = join(profile, "SingletonLock");
        // Running: the profile's lock names a live pid, and that browser will write its own Preferences as it ends.
        writeFileSync(preferences, '{"download":{"default_directory":"/elsewhere"}}');
        symlinkSync(`sandbox-host-${String(process.pid)}`, lock);
        expect(start(["https://example.com/tab"]).lines.at(-1)).toBe("https://example.com/tab");
        expect(prefs()).toBe('{"download":{"default_directory":"/elsewhere"}}');
        // A lock left by a browser that ended holds nothing.
        rmSync(lock);
        symlinkSync("sandbox-host-2147483646", lock);
        start();
        expect(JSON.parse(prefs())).toEqual(FOLDERS);
        writeFileSync(preferences, "{ torn");
        const torn = start(["https://example.com/"]);
        expect(torn.lines.at(-1)).toBe("https://example.com/");
        expect(torn.stderr).toContain("is not the JSON object Chromium writes, so it is left as it is");
        expect(prefs()).toBe("{ torn");
    });
});

// An X11-only app on the owner's screen: an X display of its own, served by xwayland-satellite on the sandbox's screen
// socket and nothing else, stopped when the app ends. The satellite here says what it was started with and keeps its
// display's socket while it runs, as the real one does (checked against a headless sway, 2026-12-07).
describe("an X11-only app on the owner's screen", () => {
    const bin = directory("x11-bin");
    const records = directory("satellite");
    // FAKE_SATELLITE=taken refuses the display FAKE_TAKEN as Xwayland does when another server holds it; =broken dies as
    // satellite does when it reaches no compositor.
    program(
        join(bin, "xwayland-satellite"),
        `#!/bin/sh
n=\${1#:}
printf '%s\\n' "args=$*" "wayland=\${WAYLAND_DISPLAY-}" "display=\${DISPLAY-unset}" "socket=\${WAYLAND_SOCKET-unset}" \\
    "runtime=$XDG_RUNTIME_DIR" "vulkan=\${VK_DRIVER_FILES-unset}" > "${records}/$n"
case "\${FAKE_SATELLITE:-ready}:$1" in
    taken:"\${FAKE_TAKEN:-}")
        echo " 2026-12-07T18:27:04.873Z INFO  xwayland_process   > _XSERVTransMakeAllCOTSServerListeners: server already running" >&2
        exit 1 ;;
    broken:*)
        echo "called \\\`Result::unwrap()\\\` on an \\\`Err\\\` value: NoCompositor" >&2
        exit 101 ;;
esac
: > "${x11Sockets}/X$n"
trap 'rm -f "${x11Sockets}/X$n"; exit 0' TERM
echo " 2026-12-07T18:26:35.031Z INFO  xwayland_satellite         > Connected to Xwayland on :$n" >&2
while :; do sleep 1 & wait $!; done
`,
    );
    program(join(bin, "Xwayland"), "#!/bin/sh\nexit 0\n");
    const app = [process.execPath, "-e", `
        const fs = require("node:fs");
        console.log(JSON.stringify({
            display: process.env.DISPLAY ?? null, wayland: process.env.WAYLAND_DISPLAY ?? null, inheritedFd: process.env.WAYLAND_SOCKET ?? null,
            toolkits: ["GDK_BACKEND", "QT_QPA_PLATFORM", "SDL_VIDEODRIVER", "ELECTRON_OZONE_PLATFORM_HINT", "XDG_SESSION_TYPE", "MOZ_ENABLE_WAYLAND"].map((name) => process.env[name] ?? null),
            runtime: process.env.XDG_RUNTIME_DIR, vulkan: process.env.VK_DRIVER_FILES ?? null,
            served: fs.existsSync(${JSON.stringify(x11Sockets)} + "/X" + process.env.DISPLAY.slice(1)),
        }));
        process.exit(17);`];
    const start = (env: Record<string, string> = {}, args: string[] = app) =>
        run(script, ["--x11", ...args], { ...PINS, PATH: `${bin}:${process.env["PATH"] ?? ""}`, DISPLAY: ":88", WAYLAND_DISPLAY: "unrestricted", WAYLAND_SOCKET: "99", MOZ_ENABLE_WAYLAND: "1", ...env });
    const leftovers = (): string[] => [...readdirSync(x11Sockets), ...readdirSync(xFiles).filter((name) => name.endsWith("-lock"))];

    test("gets a display of its own and no Wayland socket, with the GPU released, until it ends", () => {
        const result = start();
        expect(result).toMatchObject({ status: 17, stderr: "" });
        const output = JSON.parse(result.stdout);
        expect(output).toEqual({
            display: ":200",
            wayland: null,
            inheritedFd: null,
            toolkits: ["x11", "xcb", "x11", "x11", "x11", null],
            runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen\./),
            vulkan: null,
            served: true,
        });
        // Satellite reaches the sandbox's screen socket and nothing else, from a runtime directory of its own.
        const satellite = Object.fromEntries(readFileSync(join(records, "200"), "utf8").trim().split("\n").map((line) => line.split("=")));
        expect(satellite).toEqual({ args: ":200", wayland: socket, display: "unset", socket: "unset", runtime: expect.stringMatching(/^\/tmp\/intentic-on-screen-x11\./), vulkan: "unset" });
        // Stopped with the app: its display's socket is gone, and both runtime directories with it.
        expect(leftovers()).toEqual([]);
        expect([satellite["runtime"], output.runtime].map((path) => existsSync(path))).toEqual([false, false]);
        expect(start({}, [fakeBrowser("chromium")]).lines).toContain("--ozone-platform=x11");
    });

    test("skips a display another X server holds, and one taken between the look and the start", () => {
        const held = [join(x11Sockets, "X200"), join(xFiles, ".X201-lock")];
        for (const path of held) {
            writeFileSync(path, "");
        }
        expect(JSON.parse(start().stdout).display).toBe(":202");
        for (const path of held) {
            rmSync(path);
        }
        const raced = start({ FAKE_SATELLITE: "taken", FAKE_TAKEN: ":200" });
        expect(raced.status).toBe(17);
        expect(JSON.parse(raced.stdout).display).toBe(":201");
        expect(leftovers()).toEqual([]);
    });

    test("a satellite that cannot reach the screen, or is not installed, is said, and the app never starts", () => {
        const broken = start({ FAKE_SATELLITE: "broken" });
        expect(broken).toMatchObject({ status: 1, stdout: "" });
        expect(broken.stderr).toContain("NoCompositor");
        expect(leftovers()).toEqual([]);
        const missing = start({ PATH: "/usr/bin:/bin" });
        expect(missing.status).toBe(1);
        expect(missing.stderr).toContain("environment propose xwayland --pack");
    });
});
