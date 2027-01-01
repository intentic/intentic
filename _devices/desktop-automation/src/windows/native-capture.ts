import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bgrxToRgb, downscaleBgrx, encodePng, type Pixels } from "../png.js";
import { DesktopError, type DisplayInfo, type Rect, type ScreenFrame, type Size } from "../types.js";

/* THE SCREEN WITHOUT A SCRIPT, ON WINDOWS (2026-10-27). The PowerShell capture (Add-Type declaring the DPI call beside
   CopyFromScreen) is what Defender's script scanner reads as screen-grabbing malware: 54 `screenshot`, `ui_act` and
   `device` calls failed on the owner's two Windows machines from 10-09 to 10-26 with "This script contains malicious
   content and has been blocked by your antivirus software". `intentic-launch.exe` (_devices/win-launcher) ships signed
   beside the agent on every Windows device and now makes the same GDI calls itself (`--capture`, `--frame`), so it is
   asked first.

   THE CAPTURE SCRIPT IS GONE (2026-12-08). It had stayed as the fallback for a launcher that predates those flags or is
   missing, and that fallback is all that ever answered on a stock Windows 11: three `screenshot` calls on omen on 11-07
   and 11-08, under a source build with no current launcher beside it, ended in the same "malicious content" refusal,
   and the exact script was refused again on rog on 12-08. So a capture without a launcher that can take it now says
   that, and how to get one back, instead of running a script Defender calls spyware. `--displays` (the monitor list
   every whole-desktop screenshot asks for) joined the launcher the same day; its script and the frame's, which the
   scanner lets through (both checked on rog on 12-08), stay as the fallback for an older launcher. */

const LAUNCHER = "intentic-launch.exe";

// Cached per execPath once found: avoids a synchronous existsSync on every capture/frame/display call.
let cachedLauncher: { readonly execPath: string; readonly path: string } | undefined;

// Beside the running binary, where intentic-machine keeps it (local-agent launcher.ts); never looked up on PATH.
const nativeLauncher = (execPath: string = process.execPath): string | undefined => {
    if (cachedLauncher !== undefined && cachedLauncher.execPath === execPath) {
        return cachedLauncher.path;
    }
    const candidate = join(dirname(execPath), LAUNCHER);
    if (!existsSync(candidate)) {
        return undefined;
    }
    cachedLauncher = { execPath, path: candidate };
    return candidate;
};

interface RawHeader {
    readonly width: number;
    readonly height: number;
}

const rawHeader = (raw: Buffer): RawHeader | undefined => {
    if (raw.length < 12 || raw[0] !== 0x49 || raw[1] !== 0x52 || raw[2] !== 0x41 || raw[3] !== 0x57) {
        return undefined;
    }
    const width = raw.readUInt32LE(4);
    const height = raw.readUInt32LE(8);
    return width === 0 || height === 0 || raw.length < 12 + width * height * 4 ? undefined : { width, height };
};

// What the launcher writes: `IRAW`, little-endian width and height, then 4 bytes a pixel (blue, green, red, unused),
// rows top to bottom. Undefined for anything else, including a short file.
export const rawToPixels = (raw: Buffer): Pixels | undefined => {
    const header = rawHeader(raw);
    return header === undefined ? undefined : bgrxToRgb(raw, 12, header.width * 4, header.width, header.height);
};

// What a launcher that predates a flag says to it: it reads the command line as a launch, which starts with --log.
const OLDER = "expected --log first";

// How a person gets a launcher that can take screenshots: it ships with the agent and is replaced by every update.
const GET_ONE = `${LAUNCHER} ships with the agent: updating the agent, or running its install command from a sandbox's card again, puts the current one beside it.`;

// Exit and what it printed, for a launcher that has no console of its own.
const ask = (launcher: string, args: readonly string[]): Promise<{ readonly code: number | null; readonly out: string; readonly err: string }> =>
    new Promise((resolvePromise) => {
        const child = spawn(launcher, [...args], { windowsHide: true });
        let out = "";
        let err = "";
        child.stdout?.on("data", (chunk: Buffer) => {
            out += chunk.toString();
        });
        child.stderr?.on("data", (chunk: Buffer) => {
            err += chunk.toString();
        });
        child.on("error", (error) => resolvePromise({ code: null, out, err: error.message }));
        child.on("close", (code) => resolvePromise({ code, out, err }));
    });

const captureRawBuffer = async (rawPath: string, region: Rect | undefined, launcher: string | undefined): Promise<{ readonly header: RawHeader; readonly raw: Buffer }> => {
    if (launcher === undefined) {
        throw new DesktopError(`Could not capture the screen: ${LAUNCHER}, which takes screenshots on Windows, is not beside this agent. ${GET_ONE}`);
    }
    const regionArgs =
        region === undefined ? [] : ["--region", [region.x, region.y, region.width, region.height].map((value) => Math.round(value)).join(",")];
    try {
        const said = await ask(launcher, ["--capture", rawPath, ...regionArgs]);
        if (said.code !== 0 && said.err.includes(OLDER)) {
            throw new DesktopError(
                `Could not capture the screen: the ${LAUNCHER} beside this agent is older than it and cannot take screenshots. ${GET_ONE}`,
            );
        }
        if (said.code !== 0) {
            throw new DesktopError(`Could not capture the screen. ${LAUNCHER}: ${said.err.trim().slice(-300) || `exited with code ${said.code}`}`);
        }
        // a launcher that wrote nothing is answered just below in its own words
        const raw = await readFile(rawPath).catch(() => Buffer.alloc(0));
        const header = rawHeader(raw);
        if (header === undefined) {
            throw new DesktopError(`Could not capture the screen. ${LAUNCHER}: exited cleanly without writing an image`);
        }
        return { header, raw };
    } finally {
        // removing the scratch file is tidying; the capture has already answered
        await rm(rawPath, { force: true }).catch(() => undefined);
    }
};

/** The desktop (or `region` of it, in screenshot pixels) as raw RGB pixels; a DesktopError saying why not, never a script. */
export const nativeCapturePixels = async (rawPath: string, region: Rect | undefined, launcher = nativeLauncher()): Promise<Pixels> => {
    const { header, raw } = await captureRawBuffer(rawPath, region, launcher);
    return bgrxToRgb(raw, 12, header.width * 4, header.width, header.height);
};

/** Direct IRAW BGRX -> fitted RGB Pixels: skips the 25–37 MiB intermediate RGB buffer when shrinking 4K/multi-monitor shots. */
export const nativeLook = async (
    rawPath: string,
    region: Rect | undefined,
    fit: (size: Size) => Size,
    launcher = nativeLauncher(),
): Promise<{ readonly area: Rect; readonly shown: Pixels }> => {
    const { header, raw } = await captureRawBuffer(rawPath, region, launcher);
    const area: Rect =
        region === undefined ? { x: 0, y: 0, width: header.width, height: header.height } : { ...region, width: header.width, height: header.height };
    const target = fit({ width: header.width, height: header.height });
    return { area, shown: downscaleBgrx(raw, 12, header.width * 4, header.width, header.height, target.width, target.height) };
};

/** The desktop (or `region` of it, in screenshot pixels) as a PNG; a DesktopError saying why not, and never a script. */
export const nativeCapture = async (rawPath: string, region: Rect | undefined, launcher = nativeLauncher()): Promise<Buffer> =>
    encodePng(await nativeCapturePixels(rawPath, region, launcher));

/** The virtual desktop's size and top-left as the launcher reads it, or undefined (no launcher, or one without `--frame`). */
export const nativeFrame = async (launcher = nativeLauncher()): Promise<ScreenFrame | undefined> => {
    if (launcher === undefined) {
        return undefined;
    }
    const said = await ask(launcher, ["--frame"]);
    const [width, height, left, top] = said.out.trim().split(/\s+/u).map(Number);
    if (said.code !== 0 || width === undefined || height === undefined || !(width > 0) || !(height > 0)) {
        return undefined;
    }
    return { width, height, origin: { x: left ?? 0, y: top ?? 0 } };
};

// What `--displays` prints: a line a monitor, `<x> <y> <width> <height> <primary 0|1> <name>`, bounds already from the
// virtual desktop's top-left. A line that does not read so is skipped rather than guessed at.
export const parseNativeDisplays = (out: string): DisplayInfo[] =>
    out.split(/\r?\n/u).flatMap((line) => {
        const fields = /^(-?\d+) (-?\d+) (\d+) (\d+) ([01]) ?(.*)$/u.exec(line.trim());
        if (fields === null) {
            return [];
        }
        const [, x, y, width, height, primary, name] = fields;
        return Number(width) > 0 && Number(height) > 0
            ? [{ name: name ?? "", primary: primary === "1", bounds: { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } }]
            : [];
    });

/** Each monitor as the launcher lists it, or undefined (no launcher, or one that predates `--displays`). */
export const nativeDisplays = async (launcher = nativeLauncher()): Promise<DisplayInfo[] | undefined> => {
    if (launcher === undefined) {
        return undefined;
    }
    const said = await ask(launcher, ["--displays"]);
    const listed = said.code === 0 ? parseNativeDisplays(said.out) : [];
    return listed.length === 0 ? undefined : listed;
};
