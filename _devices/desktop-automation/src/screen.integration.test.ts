import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePng } from "./png.js";
import { capture, frame, pngPath } from "./screen.js";

/* Linux, a Wayland session, and a PATH holding only the screenshot tools a test puts there: which grabbers exist is
   the whole question, so the ambient machine's own must not answer it. Nor its Screenshot portal, which on a developer's
   GNOME would ask on their screen: the session bus is one that is not there. */

const ENV_KEYS = ["PATH", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "DISPLAY", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS"] as const;
const NO_BUS = `unix:path=${join(tmpdir(), "screen-test-no-bus")}`;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const pathWith = async (tools: Record<string, string>): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "screen-tools-"));
    await Promise.all(
        Object.entries(tools).map(async ([name, script]) => {
            await writeFile(join(dir, name), `#!/bin/sh\n${script}\n`);
            await chmod(join(dir, name), 0o755);
        }),
    );
    return dir;
};

beforeEach(() => {
    process.env["WAYLAND_DISPLAY"] = "wayland-0";
    process.env["XDG_SESSION_TYPE"] = "wayland";
    delete process.env["DISPLAY"];
    delete process.env["XDG_CURRENT_DESKTOP"];
    process.env["DBUS_SESSION_BUS_ADDRESS"] = NO_BUS;
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = saved[key];
        }
    }
});

// Telling someone to install a tool they already have sends them the wrong way; what the tool said is the lead.
test("an installed tool that fails is named with what it said, not reported as no tool at all", async () => {
    process.env["PATH"] = await pathWith({ grim: `echo "compositor doesn't support wlr-screencopy-unstable-v1" >&2; exit 1` });
    await expect(capture()).rejects.toThrow("Could not capture the screen. grim: compositor doesn't support wlr-screencopy-unstable-v1");
});

test("a device with no screenshot tool is told what to install", async () => {
    process.env["PATH"] = await pathWith({});
    await expect(capture()).rejects.toThrow("No screenshot tool on this device");
});

// The Screenshot portal comes after the tools under Wayland; where it cannot answer either, both are said.
test("under Wayland with no tool, the Screenshot portal is asked, and why it could not answer is said", async () => {
    process.env["PATH"] = await pathWith({});
    await expect(capture()).rejects.toThrow(/^No screenshot tool on this device, and no session bus to ask the desktop's Screenshot portal on/u);
    process.env["PATH"] = await pathWith({ grim: `echo "no screencopy" >&2; exit 1` });
    await expect(capture()).rejects.toThrow(/^Could not capture the screen\. grim: no screencopy; Screenshot portal: no session bus/u);
});

// Ubuntu 24.04's GNOME on Wayland ships no screenshot tool, and grim, which GNOME's compositor cannot serve, was named first.
test("on GNOME, gnome-screenshot is tried and named before grim", async () => {
    process.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME";
    process.env["PATH"] = await pathWith({});
    const missing = await capture().catch((error: unknown) => error);
    expect(missing).toMatchObject({ install: expect.stringMatching(/^sudo apt install gnome-screenshot,/u) });
    process.env["PATH"] = await pathWith({ grim: `printf grim > "$1"`, "gnome-screenshot": `printf gnome > "$2"` });
    expect((await capture()).toString()).toBe("gnome");
});

// Two captures started in the same millisecond (parallel tool calls) share a name made of the pid and the clock, so one
// deletes, or overwrites, the file the other is about to read.
test("each capture writes to a file of its own, even in the same millisecond", () => {
    const now = Date.now;
    Date.now = () => 1_700_000_000_000;
    try {
        expect(new Set(Array.from({ length: 50 }, () => pngPath())).size).toBe(50);
    } finally {
        Date.now = now;
    }
});

// An X11 tool under Wayland reaches only XWayland and exits cleanly with a black frame, which read as a screenshot.
test("under Wayland an X11 screenshot tool is not taken for a capture", async () => {
    process.env["PATH"] = await pathWith({ import: `printf black > "$3"`, scrot: `printf black > "$1"` });
    await expect(capture()).rejects.toThrow("No screenshot tool on this device");
});

// Every click mapped its point through the screen's size, which under Wayland only a screenshot says: one capture each.
test("under Wayland the screen's size is read off the last capture rather than a new one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "screen-count-"));
    const png = encodePng({ width: 64, height: 48, data: new Uint8Array(64 * 48 * 3) });
    const source = join(dir, "shot.png");
    await writeFile(source, png);
    // The PATH holds only the fake grim, so it copies with the cp this machine has, by its full path.
    const cp = Bun.which("cp") ?? "/bin/cp";
    process.env["PATH"] = await pathWith({ grim: `echo x >> "${dir}/count"; "${cp}" "${source}" "$1"` });
    expect(await frame()).toEqual({ width: 64, height: 48, origin: { x: 0, y: 0 } });
    await frame();
    await capture();
    await frame();
    expect((await readFile(join(dir, "count"), "utf8")).trim().split("\n")).toHaveLength(2);
});
