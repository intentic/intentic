import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { fakeTools, stubWayland } from "../fake-tools.testing.js";
import { linuxInput, unknownKeyIn } from "./input-linux.js";
import { closeRemoteDesktops } from "./portal.js";

/* Which way Wayland input goes when the Remote Desktop portal is not there: a PATH of fake tools that log how they
   were called, and a session bus address nothing listens on. */

// `which` itself must still be found, so the fake tools' folder leads a PATH that keeps the system's.
const withTools = (...tools: string[]) => {
    const dir = fakeTools(Object.fromEntries(tools.map((tool) => [tool, `echo "${tool} $*" >> "$(dirname "$0")/calls"`])));
    stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    return async (): Promise<string[]> => (await readFile(join(dir, "calls"), "utf8")).trim().split("\n");
};

afterEach(() => {
    closeRemoteDesktops();
    unstubAllEnvs();
});

test("on sway, with no portal, text goes through wtype", async () => {
    stubWayland("sway");
    const calls = withTools("wtype");
    // wtype sends the compositor a keymap holding every character, so nothing needs saying.
    expect(await linuxInput().type("-hello ż")).toBeUndefined();
    expect(await calls()).toEqual(["wtype -- -hello ż"]);
});

test("on GNOME wtype is passed over, since Mutter has no virtual keyboard, and ydotool scrolls", async () => {
    stubWayland("ubuntu:GNOME");
    const calls = withTools("wtype", "ydotool");
    await linuxInput().scroll({ x: 10.4, y: 20.6 }, "down", 3);
    expect(await calls()).toEqual(["ydotool mousemove --absolute -x 10 -y 21", "ydotool mousemove --wheel -x 0 -y -3"]);
    expect(await linuxInput().type("hi")).toBeUndefined();
    expect((await calls()).at(-1)).toBe("ydotool type -- hi");
    // ydotool presses US key positions: what it cannot press is said, not passed off as typed.
    expect(await linuxInput().type("zażółć")).toMatch(/^Typed with ydotool, .* no key for "ż", "ó", "ł", "ć": check on screen/);
});

// xdotool answers an unknown key name on stderr and exits 0, so a press of it looked like it worked.
test("a key name xdotool does not know is read off what it said", () => {
    expect(unknownKeyIn("(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n")).toBe("ctrl+NotAKey");
    expect(unknownKeyIn("Warning: something else\n")).toBeUndefined();
});

/* Sway with neither a portal nor ydotool, which is Intentic OS: its own socket moves the pointer. Two screens from a
   corner left of the layout's origin, one of them drawn at twice the pixels, so a picture 4480 wide is a layout of 2240. */
test("on sway the pointer goes through its own socket, in its layout's units", async () => {
    stubWayland("sway");
    stubEnv("SWAYSOCK", "/run/sway.sock");
    const outputs = JSON.stringify([
        { name: "HDMI-A-1", active: true, rect: { x: -960, y: 0, width: 960, height: 540 } },
        { name: "eDP-1", active: true, rect: { x: 0, y: 0, width: 1280, height: 720 } },
    ]);
    // A PNG's header, which is all its size is read from.
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.from(Uint32Array.of(4480, 1440).buffer).swap32(), Buffer.alloc(9)]);
    const dir = fakeTools({
        swaymsg: `[ "$1" = -t ] && { echo '${outputs}'; exit 0; }; echo "$*" >> "$(dirname "$0")/calls"`,
        grim: `for f in "$@"; do :; done; cp "$(dirname "$0")/screen.png" "$f"`,
    });
    await writeFile(join(dir, "screen.png"), png);
    stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    stubEnv("XDG_RUNTIME_DIR", dir);
    const calls = async (): Promise<string[]> => (await readFile(join(dir, "calls"), "utf8")).trim().split("\n");
    await linuxInput().click({ x: 2000, y: 100 }, "right");
    expect(await calls()).toEqual(["-q seat - cursor set 40 50", "-q seat - cursor press button3", "-q seat - cursor release button3"]);
    await linuxInput().scroll({ x: 0, y: 0 }, "down", 2);
    expect((await calls()).slice(3)).toEqual([
        "-q seat - cursor set -960 0",
        "-q seat - cursor press button5",
        "-q seat - cursor release button5",
        "-q seat - cursor press button5",
        "-q seat - cursor release button5",
    ]);
    await linuxInput().drag({ x: 1920, y: 0 }, { x: 2080, y: 0 });
    const drag = (await calls()).slice(8);
    expect(drag.slice(0, 2)).toEqual(["-q seat - cursor set 0 0", "-q seat - cursor press button1"]);
    expect(drag.slice(-2)).toEqual(["-q seat - cursor set 80 0", "-q seat - cursor release button1"]);
});
