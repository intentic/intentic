import { existsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SETTLES, stubEnv, unstubAllEnvs, waitFor } from "@intentic/testing/bun";
import { fakeSway, fakeTools, stubWayland } from "../fake-tools.testing.js";
import { linuxApps } from "./apps-linux.js";

/* The clipboard tools' exit status is the answer: a wl-copy that could not reach the compositor reported success. */

const withWlCopy = (script: string): string => {
    const dir = fakeTools({ "wl-copy": script });
    stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    return dir;
};

beforeEach(() => stubWayland());
afterEach(() => unstubAllEnvs());

test("a clipboard tool that fails is a failure, with what it said", async () => {
    withWlCopy(`cat >/dev/null; echo "Failed to connect to a Wayland server" >&2; exit 1`);
    await expect(linuxApps.writeClipboard("secret")).rejects.toThrow('"wl-copy" could not set the clipboard: Failed to connect to a Wayland server');
});

test("a clipboard tool that leaves a copy of itself serving the text answers at its own exit", async () => {
    // As wl-copy does: read the text, fork a child that keeps stderr open, and exit 0. The child marks when it ends,
    // which must come after the write has answered.
    const dir = withWlCopy(`cat >/dev/null; (sleep 5; touch "$(dirname "$0")/child-ended") & exit 0`);
    await linuxApps.writeClipboard("text");
    expect(existsSync(join(dir, "child-ended"))).toBe(false);
});

/* Intentic OS: sway, no xdg-open, and the app its screen is. */
const onIntenticOs = (): ((expected: number) => Promise<string[]>) => {
    const dir = fakeTools({ "intentic-desktop": `echo "$*" >> "$(dirname "$0")/calls"`, which: `[ -x "$(dirname "$0")/$1" ]` });
    // Only the fakes: this machine may have an xdg-open. `sh` and `dirname` are found by their full paths' links.
    for (const tool of ["dirname"]) {
        writeFileSync(join(dir, tool), `#!/bin/sh\nexec ${Bun.which(tool)} "$@"\n`, { mode: 0o755 });
    }
    stubEnv("PATH", dir);
    return async (expected) =>
        await waitFor(async () => {
            const lines = (await readFile(join(dir, "calls"), "utf8")).trim().split("\n");
            expect(lines).toHaveLength(expected);
            return lines;
        }, SETTLES);
};

test("with no xdg-open but Intentic's app, a page is a tab of its browser and a file its own page", async () => {
    const calls = onIntenticOs();
    await linuxApps.launch("https://music.example/watch?v=1&list=2");
    await calls(1);
    await linuxApps.launch("www.example.com");
    await calls(2);
    await linuxApps.launch(import.meta.path);
    expect(await calls(3)).toEqual(["--browser https://music.example/watch?v=1&list=2", "--browser https://www.example.com", import.meta.path]);
    await expect(linuxApps.launch("mailto:someone@example.com")).rejects.toThrow('Nothing on this device opens "mailto:someone@example.com"');
});

test("sway's windows are listed in pixels of the picture, and one is focused by its own number alone", async () => {
    const sway = await fakeSway(
        [
            { name: "HDMI-A-1", active: true, rect: { x: 0, y: 0, width: 1920, height: 1080 }, current_mode: { width: 3840, height: 2160 } },
            { name: "eDP-1", active: true, rect: { x: 1920, y: 0, width: 1920, height: 1080 }, current_mode: { width: 1920, height: 1080 } },
        ],
        { id: 1, nodes: [{ id: 9, name: "Intentic Browser 2", app_id: "intentic-browser", rect: { x: 1920, y: 0, width: 1920, height: 1080 }, focused: true, nodes: [] }] },
    );
    expect(await linuxApps.windows()).toEqual([
        { id: "9", title: "Intentic Browser 2", app: "intentic-browser", bounds: { x: 3840, y: 0, width: 3840, height: 2160 }, focused: true },
    ]);
    await linuxApps.focusWindow("9");
    expect(sway.trips).toEqual([["[con_id=9] focus"]]);
    await expect(linuxApps.focusWindow("9] exec xterm; [con_id=9")).rejects.toThrow("is not a window id");
    sway.close();
});

test("when wmctrl fails on a client without WM_CLIENT_MACHINE, the managed window is still there", async () => {
    const dir = fakeTools({
        wmctrl: "exit 1",
        xdotool: "echo 4194346",
        xwininfo: `echo '  0x40002a "ONLYOFFICE": ("DesktopEditors" "ONLYOFFICE")  1280x800+0+0  +0+0'`,
        xprop: `case "$2" in
            -root) echo '_NET_CLIENT_LIST: window id # 0x40002a, 0x500000' ;;
            -id) echo '_NET_WM_PID = 3052
WM_CLASS = "DesktopEditors", "ONLYOFFICE"
_NET_WM_NAME = "ONLYOFFICE"' ;;
        esac`,
    });
    stubEnv("WAYLAND_DISPLAY", undefined);
    stubEnv("XDG_SESSION_TYPE", "x11");
    stubEnv("DISPLAY", ":99");
    // A machine may have a real screen there, which would answer before the fakes are asked.
    stubEnv("INTENTIC_X11_DIRECT", "0");
    stubEnv("PATH", dir);
    expect(await linuxApps.windows()).toEqual([
        { id: "0x0040002a", title: "ONLYOFFICE", app: "ONLYOFFICE", pid: 3052, focused: true, bounds: { x: 0, y: 0, width: 1280, height: 800 } },
    ]);
});
