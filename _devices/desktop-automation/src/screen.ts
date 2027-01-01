import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { screenshotThroughPortal } from "./linux/screenshot-portal.js";
import { swayLayout, swayRunning } from "./linux/sway.js";
import { x11CapturePixels, x11Displays, x11Frame } from "./linux/x11.js";
import { parseDisplaysJson, parseXrandrMonitors } from "./parse.js";
import { decodePng, encodePng } from "./png.js";
import { environment, has, run } from "./run.js";
import { DesktopError, type DisplayInfo, type Pixels, type Rect, type ScreenFrame } from "./types.js";
import { PS_UTF8_OUTPUT } from "./windows/powershell.js";
import { WINDOWS_DPI_AWARE } from "./windows/windows-dpi.js";
import { nativeCapture, nativeCapturePixels, nativeDisplays, nativeFrame, nativeLook } from "./windows/native-capture.js";
import { HostFrameSchema, windowsHost } from "./windows/windows-host.js";

// Screen capture and geometry across platforms. Windows captures through the launcher shipped beside the agent
// (windows/native-capture.ts), never a script; Linux tries a list of candidate tools in order, since each desktop's
// screenshot program varies, and a total failure names what to install. PNG goes to a temp file rather than a pipe,
// since several tools only write to a path.

// Unique per call: parallel captures in one millisecond would otherwise share a file that the first to finish deletes.
export const pngPath = (): string => join(tmpdir(), `intentic-desktop-${process.pid}-${Date.now()}-${randomUUID()}.png`);

interface Grabber {
    readonly command: string;
    readonly args: (out: string) => string[];
    readonly install: string;
}

export const isWayland = (): boolean => environment()["XDG_SESSION_TYPE"] === "wayland" || environment()["WAYLAND_DISPLAY"] !== undefined;

const grabbers = (): Grabber[] => {
    const waylandTools: Grabber[] = [
        { command: "grim", args: (path) => [path], install: "sudo apt install grim  (or your distro's package)" },
        { command: "gnome-screenshot", args: (path) => ["-f", path], install: "sudo apt install gnome-screenshot" },
        { command: "spectacle", args: (path) => ["-b", "-n", "-o", path], install: "sudo apt install kde-spectacle" },
    ];
    // The desktop's own tool leads: grim needs wlroots' screencopy (sway, Hyprland), which GNOME's and KDE's compositors
    // lack, so there it only fails, and Ubuntu 24.04 ships none of the three, so its hint came first and led nowhere.
    const desktop = (environment()["XDG_CURRENT_DESKTOP"] ?? "").toUpperCase();
    const own = desktop.includes("GNOME") ? "gnome-screenshot" : desktop.includes("KDE") ? "spectacle" : "grim";
    waylandTools.sort((a, b) => Number(b.command === own) - Number(a.command === own));
    const x11Tools: Grabber[] = [
        { command: "import", args: (path) => ["-window", "root", path], install: "sudo apt install imagemagick" },
        { command: "scrot", args: (path) => [path], install: "sudo apt install scrot" },
        // One frame of x11grab: what a machine with ffmpeg and no screenshot program has (the sandbox's own displays,
        // where ffmpeg is already there to stream them). No cursor, like the others.
        {
            command: "ffmpeg",
            args: (path) => [
                "-loglevel",
                "error",
                "-f",
                "x11grab",
                "-draw_mouse",
                "0",
                "-i",
                environment()["DISPLAY"] ?? ":0",
                "-frames:v",
                "1",
                "-y",
                path,
            ],
            install: "sudo apt install ffmpeg",
        },
        { command: "gnome-screenshot", args: (path) => ["-f", path], install: "sudo apt install gnome-screenshot" },
    ];
    // Under Wayland an X11 tool reaches only XWayland, and hands back a black frame with a clean exit (2026-12-04), so
    // it is no fallback there.
    return isWayland() ? waylandTools : [...x11Tools, ...waylandTools];
};

// A grabber that is not installed, as `attempt` says it; every other failure is carried as what the tool said.
const MISSING = "missing";

// Undefined once the tool exited cleanly; otherwise MISSING, or the tail of what it said on the way out.
const attempt = (command: string, args: readonly string[]): Promise<string | undefined> =>
    new Promise((resolvePromise) => {
        const child = spawn(command, [...args], { windowsHide: true, env: environment() });
        let said = "";
        child.stderr?.on("data", (chunk: Buffer) => {
            said += chunk.toString();
        });
        child.on("error", (error: NodeJS.ErrnoException) => resolvePromise(error.code === "ENOENT" ? MISSING : error.message));
        child.on("close", (code) =>
            resolvePromise(code === 0 ? undefined : said.trim() === "" ? `exited with code ${code}` : said.trim().slice(-300)),
        );
    });

export const hasGraphicalSession = (): boolean =>
    process.platform === "win32" || environment()["DISPLAY"] !== undefined || environment()["WAYLAND_DISPLAY"] !== undefined;

/* THE SCREEN'S SIZE UNDER WAYLAND (2026-12-04), which no unprivileged program may ask the compositor for: it was read
   off a whole screenshot every time, so every click on GNOME captured the screen once to map its point, and its
   confirming look twice more. Every Linux capture is of the whole screen, so each one leaves its size here, and a size
   read in the last half minute stands; past that, or for another display, the screen is captured again. */
const SIZE_FRESH_MS = 30_000;
let lastSize: { readonly display: string; readonly width: number; readonly height: number; readonly at: number } | undefined;

const waylandDisplay = (): string => `${environment()["XDG_RUNTIME_DIR"] ?? ""}/${environment()["WAYLAND_DISPLAY"] ?? ""}`;

const remember = (png: Buffer): Buffer => {
    if (process.platform === "linux" && isWayland() && isPng(png)) {
        lastSize = { display: waylandDisplay(), ...pngSize(png), at: Date.now() };
    }
    return png;
};

// Direct raw-pixel capture (Windows IRAW, X11 GetImage) avoids a PNG encode+decode round-trip in `shoot` and
// `captureDigest`. Wayland and fallback paths still decode their PNG capture.
export const capturePixels = async (region?: Rect): Promise<Pixels> => {
    if (!hasGraphicalSession()) {
        throw new DesktopError("This device has no graphical session right now (no DISPLAY or WAYLAND_DISPLAY), so there is no screen.");
    }
    if (process.platform === "win32") {
        return await nativeCapturePixels(`${pngPath()}.raw`, region);
    }
    if (process.platform === "linux" && !isWayland()) {
        const direct = await x11CapturePixels(region);
        if (direct !== undefined) {
            return direct;
        }
    }
    return decodePng(await capture(region));
};

// Windows and X11 direct cut `region` out while capturing; the CLI Linux tools hand back the whole screen, which the caller cuts.
export const capture = async (region?: Rect): Promise<Buffer> => {
    if (!hasGraphicalSession()) {
        throw new DesktopError("This device has no graphical session right now (no DISPLAY or WAYLAND_DISPLAY), so there is no screen.");
    }
    const out = pngPath();
    // Windows has only the signed launcher, whose GDI calls no script scanner reads (windows/native-capture.ts).
    if (process.platform === "win32") {
        return await nativeCapture(`${out}.raw`, region);
    }
    // Direct X11 GetImage over the display socket avoids spawning import/ffmpeg and writing a temp file. Never used
    // under Wayland: an X11 grabber there reaches only XWayland and returns a black frame.
    if (process.platform === "linux" && !isWayland()) {
        const direct = await x11CapturePixels(region);
        if (direct !== undefined) {
            return encodePng(direct);
        }
    }
    // An installed tool that failed is reported as itself: the install hint below is only for a device that has none.
    const failures: string[] = [];
    try {
        for (const grabber of grabbers()) {
            const failed = await attempt(grabber.command, grabber.args(out));
            if (failed === MISSING) {
                continue;
            }
            if (failed !== undefined) {
                failures.push(`${grabber.command}: ${failed}`);
                continue;
            }
            // a grabber that wrote nothing is reported just below, with the others, in its own words
            const png = await readFile(out).catch(() => undefined);
            if (png !== undefined && png.length > 0) {
                return remember(png);
            }
            failures.push(`${grabber.command}: exited cleanly without writing an image`);
        }
        // Wayland with no tool that worked: the desktop's Screenshot portal, which needs nothing installed and asks the
        // person once (linux/screenshot-portal.ts). After the tools, which answer without any question.
        let portal = "";
        if (process.platform === "linux" && isWayland()) {
            try {
                const png = await screenshotThroughPortal(environment());
                if (isPng(png)) {
                    return remember(png);
                }
                portal = "the desktop's Screenshot portal answered an image that is not a PNG";
            } catch (error) {
                portal = errorMessage(error);
            }
        }
        if (failures.length > 0) {
            throw new DesktopError(`Could not capture the screen. ${[...failures, ...(portal === "" ? [] : [`Screenshot portal: ${portal}`])].join("; ")}`);
        }
        throw new DesktopError(
            portal === "" ? "No screenshot tool on this device." : `No screenshot tool on this device, and ${portal}.`,
            grabbers()
                .map((grabber) => grabber.install)
                .join(", or — "),
        );
    } finally {
        // removing the scratch file is tidying; the capture has already answered or thrown
        await rm(out, { force: true }).catch(() => undefined);
    }
};

// Reads width/height from the PNG IHDR at fixed offsets: the fallback when the OS cannot report geometry (Wayland
// hides it from unprivileged clients).
const isPng = (png: Buffer): boolean => png.length >= 24 && png.readUInt32BE(0) === 0x89504e47;

export const pngSize = (png: Buffer): { width: number; height: number } => {
    if (!isPng(png)) {
        throw new DesktopError("That is not a PNG, so its size cannot be read.");
    }
    return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
};

const WINDOWS_FRAME =
    `${WINDOWS_DPI_AWARE}Add-Type -AssemblyName System.Windows.Forms; ` +
    `$b = [System.Windows.Forms.SystemInformation]::VirtualScreen; ` +
    `Write-Output "$($b.Width) $($b.Height) $($b.Left) $($b.Top)"`;

// Direct IRAW BGRX -> fitted RGB Pixels on Windows: skips the 25–37 MiB full-res RGB buffer on 4K/multi-monitor screens.
export const windowsLook = async (
    region: Rect | undefined,
    fit: (size: { readonly width: number; readonly height: number }) => { readonly width: number; readonly height: number },
): Promise<{ readonly area: Rect; readonly shown: Pixels }> => await nativeLook(`${pngPath()}.raw`, region, fit);

export const frame = async (): Promise<ScreenFrame> => {
    if (process.platform === "win32") {
        // When the persistent host is already warm, reading GetSystemMetrics takes ~0.2 ms with no process spawn.
        const host = windowsHost();
        if (host.running) {
            const warm = await host.callWith({ op: "frame" }, HostFrameSchema).catch(() => undefined);
            if (warm !== undefined) {
                return { width: warm.width, height: warm.height, origin: { x: warm.x, y: warm.y } };
            }
        }
        // The launcher's GDI read first, the script only where it has none (windows/native-capture.ts).
        const native = await nativeFrame();
        if (native !== undefined) {
            return native;
        }
        // The virtual desktop, same as CopyFromScreen; left edge can be negative for a monitor left of primary.
        const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_FRAME]);
        const [width, height, left, top] = out.trim().split(/\s+/).map(Number);
        if (width === undefined || height === undefined || Number.isNaN(width) || Number.isNaN(height)) {
            throw new DesktopError("Could not read this device's screen size.");
        }
        return { width, height, origin: { x: left ?? 0, y: top ?? 0 } };
    }
    if (!isWayland()) {
        // Direct X11 GetGeometry answers in ~0.03 ms; xdotool is the fallback when X11 cannot be reached directly.
        const direct = await x11Frame();
        if (direct !== undefined) {
            return direct;
        }
        const out = await run("xdotool", ["getdisplaygeometry"], "sudo apt install xdotool");
        const [width, height] = out.trim().split(/\s+/).map(Number);
        if (width !== undefined && height !== undefined && !Number.isNaN(width) && !Number.isNaN(height)) {
            return { width, height, origin: { x: 0, y: 0 } };
        }
    }
    // Sway says where its screens lie, and grim's picture of them follows from that.
    if (isWayland() && swayRunning()) {
        const { width, height } = await swayLayout();
        return { width, height, origin: { x: 0, y: 0 } };
    }
    const known = lastSize;
    if (isWayland() && known !== undefined && known.display === waylandDisplay() && Date.now() - known.at < SIZE_FRESH_MS) {
        return { width: known.width, height: known.height, origin: { x: 0, y: 0 } };
    }
    // Wayland, or X11 with a bad xdotool answer: the screenshot is the only honest source.
    return { ...pngSize(await capture()), origin: { x: 0, y: 0 } };
};

// Each monitor's bounds relative to the virtual desktop's top-left, so they share the screenshot's pixels: the
// fallback for a launcher without `--displays`. Asked in UTF-8 like every answer read back as text (powershell.ts).
const WINDOWS_DISPLAYS =
    `${PS_UTF8_OUTPUT}${WINDOWS_DPI_AWARE}Add-Type -AssemblyName System.Windows.Forms; ` +
    `$v = [System.Windows.Forms.SystemInformation]::VirtualScreen; ` +
    `$list = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [pscustomobject]@{ name = $_.DeviceName; primary = $_.Primary; ` +
    `x = $_.Bounds.X - $v.Left; y = $_.Bounds.Y - $v.Top; width = $_.Bounds.Width; height = $_.Bounds.Height } }); ` +
    `ConvertTo-Json -Compress -Depth 3 -InputObject $list`;

// The whole frame as one display: what a desktop that will not list its monitors is taken to have.
const single = async (): Promise<DisplayInfo[]> => {
    const { width, height } = await frame();
    return [{ name: "screen", primary: true, bounds: { x: 0, y: 0, width, height } }];
};

const primaryFirst = (displays: DisplayInfo[]): DisplayInfo[] => displays.toSorted((a, b) => Number(b.primary) - Number(a.primary));

export const displays = async (): Promise<DisplayInfo[]> => {
    if (process.platform === "win32") {
        // The launcher's own walk of the monitors first, the script only where it has none (windows/native-capture.ts).
        const native = await nativeDisplays();
        if (native !== undefined) {
            return primaryFirst(native);
        }
        const listed = parseDisplaysJson((await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_DISPLAYS])).trim());
        return listed.length === 0 ? await single() : primaryFirst(listed);
    }
    if (process.platform !== "linux") {
        return await single();
    }
    if (isWayland() && swayRunning()) {
        return primaryFirst([...(await swayLayout()).displays]);
    }
    if (!isWayland()) {
        // Direct RandR 1.5 RRGetMonitors (~0.1 ms vs scanning PATH and spawning xrandr).
        const direct = await x11Displays();
        if (direct !== undefined && direct.length > 0) {
            return primaryFirst(direct);
        }
        if (await has("xrandr")) {
            // monitors xrandr cannot list fall back to the one screen single() reads
            const listed = parseXrandrMonitors(await run("xrandr", ["--listactivemonitors"]).catch(() => ""));
            return listed.length === 0 ? await single() : primaryFirst(listed);
        }
    }
    return await single();
};
