import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { fakeSway, fakeTools, stubWayland } from "../fake-tools.testing.js";
import { clickActs, scrollActs } from "../pointer-acts.js";
import { linuxInput, portalPointing, unknownKeyIn } from "./input-linux.js";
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
    await linuxInput().click({ x: 1, y: 2 }, "right", { times: 2, holdMs: 1 });
    expect((await calls()).slice(-5)).toEqual([
        "ydotool mousemove --absolute -x 1 -y 2",
        "ydotool click 0x41",
        "ydotool click 0x81",
        "ydotool click 0x41",
        "ydotool click 0x81",
    ]);
    await linuxInput().click({ x: 1, y: 2 }, "middle");
    expect((await calls()).at(-1)).toBe("ydotool click 0xC2");
    expect(await linuxInput().type("hi")).toBeUndefined();
    expect((await calls()).at(-1)).toBe("ydotool type -- hi");
    // ydotool presses US key positions: what it cannot press is said, not passed off as typed.
    expect(await linuxInput().type("zażółć")).toMatch(/^Typed with ydotool, .* no key for "ż", "ó", "ł", "ć": check on screen/);
});

/* A portal that writes down what it is asked, and stops answering at the step named. */
const portal = (failsAt = "") => {
    const asked: string[] = [];
    const ask = (name: string) => async (...args: readonly unknown[]): Promise<void> => {
        const said = `${name} ${args.filter((arg) => typeof arg !== "object").join(" ")}`.trim();
        asked.push(said);
        if (said === failsAt) {
            throw new Error("the person took it back");
        }
    };
    return { asked, motion: ask("motion"), button: ask("button"), keysym: ask("keysym"), scroll: ask("scroll"), scrollSmoothly: ask("smoothly") };
};
const SCREEN = { width: 100, height: 100, origin: { x: 0, y: 0 } };

test("through the portal whole notches go as a wheel's and a part of one as a touchpad's", async () => {
    const whole = portal();
    await portalPointing(whole, scrollActs({ x: 1, y: 2 }, "down", 2), SCREEN);
    expect(whole.asked).toEqual(["motion", "scroll 0 2"]);
    const part = portal();
    await portalPointing(part, scrollActs({ x: 1, y: 2 }, "left", 0.5), SCREEN);
    expect(part.asked).toEqual(["motion", "smoothly 1 -7.5"]);
});

test("through the portal a click with a key held lets go of both, and does so when it is cut short", async () => {
    const CTRL = 0xffe3;
    const click = clickActs({ x: 1, y: 2 }, "left", { holding: ["ctrl"] }, 0);
    const done = portal();
    await portalPointing(done, click, SCREEN);
    expect(done.asked).toEqual(["motion", `keysym ${CTRL} true`, "button left true", "button left false", `keysym ${CTRL} false`]);
    const cut = portal("button left true");
    await expect(portalPointing(cut, click, SCREEN)).rejects.toThrow("the person took it back");
    expect(cut.asked.slice(-2).toSorted()).toEqual(["button left false", `keysym ${CTRL} false`]);
});

// xdotool answers an unknown key name on stderr and exits 0, so a press of it looked like it worked.
test("a key name xdotool does not know is read off what it said", () => {
    expect(unknownKeyIn("(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n(symbol) No such key name 'ctrl+NotAKey'. Ignoring it.\n")).toBe("ctrl+NotAKey");
    expect(unknownKeyIn("Warning: something else\n")).toBeUndefined();
});

/* Sway with neither a portal nor the helper: its own socket moves the pointer, each action in as few round trips as it
   takes. Two screens from a corner left of the layout's zero, one of them drawn at twice the pixels, so a picture 4480
   wide is a layout of 2240, and `cursor set` counts from that corner. */
test("on sway the pointer goes through its own socket, in its layout's units", async () => {
    stubWayland("sway");
    withTools();
    const sway = await fakeSway([
        { name: "HDMI-A-1", active: true, rect: { x: -960, y: 0, width: 960, height: 540 }, current_mode: { width: 1920, height: 1080 } },
        { name: "eDP-1", active: true, rect: { x: 0, y: 0, width: 1280, height: 720 }, current_mode: { width: 1280, height: 720 } },
    ]);
    await linuxInput().click({ x: 2000, y: 100 }, "right");
    expect(sway.trips).toEqual([["seat - cursor set 1000.00 50.00", "seat - cursor press button3", "seat - cursor release button3"]]);
    await linuxInput().scroll({ x: 0, y: 0 }, "down", 2);
    expect(sway.trips[1]).toEqual([
        "seat - cursor set 0.00 0.00",
        "seat - cursor press button5",
        "seat - cursor release button5",
        "seat - cursor press button5",
        "seat - cursor release button5",
    ]);
    await linuxInput().drag([{ x: 1920, y: 0 }, { x: 2080, y: 0 }]);
    const drag = sway.trips.slice(2);
    expect(drag[0]).toEqual(["seat - cursor set 960.00 0.00", "seat - cursor press button1"]);
    // Over its end it moves to and fro by a pixel, for a program to hear of it, and lets go on the place itself.
    expect(drag.slice(-3)).toEqual([["seat - cursor set 1040.00 0.00"], ["seat - cursor set 1039.50 0.00"], ["seat - cursor set 1040.00 0.00", "seat - cursor release button1"]]);
    const before = sway.trips.length;
    await expect(linuxInput().click({ x: 0, y: 0 }, "left", { holding: ["ctrl"] })).rejects.toThrow("hold no key while it clicks");
    await expect(linuxInput().touch([{ x: 0, y: 0 }], 60)).rejects.toThrow("takes no touch");
    // Where there is a helper and it does not run, that is what is said, and not that the desktop takes no touch.
    await expect(linuxInput({ hands: ["no-such-helper"] }).pinch({ x: 0, y: 0 }, 2)).rejects.toThrow(/^The helper that lends fingers did not start \(.*no-such-helper.*\)\. Use the mouse/);
    expect(sway.trips).toHaveLength(before);
    sway.close();
});
