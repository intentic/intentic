import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linuxInput } from "./input-linux.js";
import { closeRemoteDesktops } from "./portal.js";

/* Which way Wayland input goes when the Remote Desktop portal is not there: a PATH of fake tools that log how they
   were called, and a session bus address nothing listens on. */

const ENV_KEYS = ["PATH", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "DISPLAY", "XDG_CURRENT_DESKTOP", "DBUS_SESSION_BUS_ADDRESS"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let dir = "";
const log = (): string => join(dir, "calls");

const fakes = async (...tools: string[]): Promise<void> => {
    for (const tool of tools) {
        await writeFile(join(dir, tool), `#!/bin/sh\necho "${tool} $*" >> "${log()}"\n`);
        await chmod(join(dir, tool), 0o755);
    }
};

const calls = async (): Promise<string[]> => (await readFile(log(), "utf8").catch(() => "")).trim().split("\n").filter((line) => line !== "");

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "wayland-input-"));
    // `which` itself must still be found, so the fake tools' folder leads a PATH that keeps the system's.
    process.env["PATH"] = `${dir}:/usr/bin:/bin`;
    process.env["WAYLAND_DISPLAY"] = "wayland-0";
    process.env["XDG_SESSION_TYPE"] = "wayland";
    process.env["DBUS_SESSION_BUS_ADDRESS"] = `unix:path=${join(dir, "no-bus")}`;
    delete process.env["DISPLAY"];
});

afterEach(() => {
    closeRemoteDesktops();
    for (const key of ENV_KEYS) {
        if (saved[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = saved[key];
        }
    }
});

const hasSystem = async (tool: string): Promise<boolean> => (await Bun.$`command -v ${tool}`.quiet().nothrow()).exitCode === 0;

test("on sway, with no portal, text goes through wtype", async () => {
    if (await hasSystem("wtype")) {
        return;
    }
    process.env["XDG_CURRENT_DESKTOP"] = "sway";
    await fakes("wtype");
    // wtype sends the compositor a keymap holding every character, so nothing needs saying.
    expect(await linuxInput().type("-hello ż")).toBeUndefined();
    expect(await calls()).toEqual(["wtype -- -hello ż"]);
});

test("on GNOME wtype is passed over, since Mutter has no virtual keyboard, and ydotool scrolls", async () => {
    if ((await hasSystem("wtype")) || (await hasSystem("ydotool"))) {
        return;
    }
    process.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME";
    await fakes("wtype", "ydotool");
    await linuxInput().scroll({ x: 10.4, y: 20.6 }, "down", 3);
    expect(await calls()).toEqual(["ydotool mousemove --absolute -x 10 -y 21", "ydotool mousemove --wheel -x 0 -y -3"]);
    expect(await linuxInput().type("hi")).toBeUndefined();
    expect((await calls()).at(-1)).toBe("ydotool type -- hi");
    // ydotool presses US key positions: what it cannot press is said, not passed off as typed.
    expect(await linuxInput().type("zażółć")).toMatch(/^Typed with ydotool, .* no key for "ż", "ó", "ł", "ć": check on screen/);
});

test("on GNOME with no portal and no tool, the refusal says what the person can do", async () => {
    if ((await hasSystem("wtype")) || (await hasSystem("ydotool"))) {
        return;
    }
    process.env["XDG_CURRENT_DESKTOP"] = "ubuntu:GNOME";
    const refusal = await linuxInput()
        .click({ x: 1, y: 1 }, "left")
        .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(Error);
    expect(String(refusal)).toMatch(/GNOME on Wayland, and this agent reaches no session bus to ask its Remote Desktop portal on \(Could not reach the session bus/);
    expect(String(refusal)).toContain("xdg-desktop-portal-gnome");
});
