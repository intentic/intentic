import { readFile } from "node:fs/promises";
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
