import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { fakeSway, fakeTools, stubWayland } from "../fake-tools.testing.js";
import { desktop } from "../index.js";
import { FrameLog, shoot } from "../frames.js";
import { closeHands } from "./hands.js";
import { closeRemoteDesktops } from "./portal.js";

/* The helper that stays, played by a script that writes down what it is asked and answers as `ic os hands` does: which
   of a desktop's methods go to it, in what terms, and what is done where it does not run. */

const HELPER = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const said = (answer) => process.stdout.write(JSON.stringify(answer) + "\\n");
said({ ready: true, speaks: 2 });
// allow(timing-hazards): the loop hears one request after another; its pauses part a picture in two, as a pipe does, and hold a long wait
for await (const line of createInterface({ input: process.stdin })) {
    const { id, ...asked } = JSON.parse(line);
    appendFileSync(process.env.ASKED, JSON.stringify({ ...asked, by: process.pid }) + "\\n");
    if (asked.do === "settle" && asked.noneMs > 1000) {
        await new Promise((resolve) => setTimeout(resolve, asked.noneMs));
    }
    if (asked.do === "look" || (asked.do === "settle" && asked.to)) {
        const [width, height] = asked.to;
        const picture = Buffer.alloc(width * height * 3, 7);
        process.stdout.write(JSON.stringify({ id, width, height, bytes: picture.length, ...(asked.do === "settle" ? { outcome: "settled" } : {}) }) + "\\n");
        process.stdout.write(picture.subarray(0, 1000));
        await new Promise((resolve) => setTimeout(resolve, 5));
        process.stdout.write(picture.subarray(1000));
    } else if (asked.do === "keys" && asked.keys.some(([code]) => code === 1)) {
        said({ id, error: "the compositor took the keyboard away" });
    } else {
        const dropped = (asked.acts ?? []).findLast(([act]) => act === "drop") === undefined ? {} : { taken: asked.acts[0][1] !== 1 };
        said({ id, ...dropped, ...(asked.do === "settle" ? { outcome: "settled" } : {}) });
    }
}
`;

const OUTPUTS = [
    { name: "HDMI-A-1", active: true, rect: { x: 0, y: 0, width: 1920, height: 1080 }, current_mode: { width: 3840, height: 2160 } },
    { name: "eDP-1", active: true, rect: { x: 1920, y: 0, width: 1920, height: 1080 }, current_mode: { width: 1920, height: 1080 } },
];

const withHelper = async () => {
    const dir = mkdtempSync(join(tmpdir(), "hands-"));
    writeFileSync(join(dir, "helper.mjs"), HELPER);
    writeFileSync(join(dir, "asked"), "");
    stubEnv("ASKED", join(dir, "asked"));
    const sway = await fakeSway(OUTPUTS);
    const told = async (): Promise<Record<string, unknown>[]> =>
        (await readFile(join(dir, "asked"), "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as Record<string, unknown>);
    const asked = async (): Promise<Record<string, unknown>[]> => (await told()).map(({ by: _by, ...request }) => request);
    // Which of the helpers was asked each thing.
    const askers = async (): Promise<unknown[][]> => (await told()).map(({ do: what, by }) => [what, by]);
    return { screen: desktop({ hands: [process.execPath, join(dir, "helper.mjs")] }), asked, askers, sway };
};

beforeEach(() => stubWayland("sway"));
afterEach(() => {
    closeHands();
    closeRemoteDesktops();
    unstubAllEnvs();
});

test("the pointer, the keys and a look go to the helper, in pixels of the whole picture", async () => {
    const { screen, asked, sway } = await withHelper();
    await screen.click({ x: 5000, y: 100 }, "left");
    await screen.scroll({ x: 10, y: 20 }, "up", 3);
    await screen.type("ab");
    await screen.type("c");
    const shot = await shoot(screen, new FrameLog(), { x: 3840, y: 0, width: 3840, height: 2160 });
    expect([shot.frame.width, shot.frame.height, shot.png.length > 0]).toEqual([1429, 804, true]);
    const [click, scroll, keymap, keys, more, look] = await asked();
    expect(click).toEqual({ do: "pointer", size: [7680, 2160], acts: [["move", 5000, 100], ["press", 272], ["release", 272]] });
    expect(scroll?.["acts"]).toEqual([["move", 10, 20], ["wheel", 0, -3]]);
    expect(keymap?.["do"]).toBe("keymap");
    expect(keys).toEqual({ do: "keys", keys: [[30, 1, 0], [30, 0, 0], [48, 1, 0], [48, 0, 0]] });
    // The same layout is not handed over twice.
    expect(more?.["do"]).toBe("keys");
    expect(look).toEqual({ do: "look", scale: 2, region: [3840, 0, 3840, 2160], to: [1429, 804] });
    // Nothing went through sway's own pointer.
    expect(sway.trips).toEqual([]);
    sway.close();
});

test("modifiers, finer scrolling, drags and fingers go in one request each, and what nobody took is said", async () => {
    const { screen, asked, sway } = await withHelper();
    await screen.click({ x: 5, y: 6 }, "left", { times: 2, holding: ["ctrl", "shift"], holdMs: 30 });
    await screen.scroll({ x: 1, y: 2 }, "up", 0.2, ["ctrl"]);
    expect(await screen.drag([{ x: 0, y: 0 }, { x: 80, y: 0 }], { holding: ["alt"], holdMs: 200 })).toBeUndefined();
    expect(await screen.drag([{ x: 1, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 8 }])).toBe(false);
    await screen.touch([{ x: 7, y: 8 }], 60);
    await screen.touch([{ x: 0, y: 0 }, { x: 40, y: 0 }], 32);
    await screen.pinch({ x: 3, y: 4 }, 2);
    const [click, scroll, drag, short, tap, swipe, pinch] = (await asked()).map(({ acts }) => acts as unknown[][]);
    const press = [["press", 272], ["rest", 30], ["release", 272]];
    expect(click).toEqual([["move", 5, 6], ["key", 29, 1, 4], ["key", 42, 1, 5], ...press, ...press, ["key", 42, 0, 4], ["key", 29, 0, 0]]);
    expect(scroll).toEqual([["move", 1, 2], ["key", 29, 1, 4], ["scroll", 0, -3], ["key", 29, 0, 0]]);
    // It starts with two short moves, and holds over its end before it lets go.
    expect(drag?.slice(0, 7)).toEqual([["move", 0, 0], ["key", 56, 1, 8], ["press", 272], ["rest", 8], ["move", 6, 0], ["rest", 8], ["move", 12, 0]]);
    expect(drag?.slice(-4)).toEqual([["move", 80, 0], ["rest", 200], ["drop", 272], ["key", 56, 0, 0]]);
    // It goes by way of the corner.
    expect(short?.filter(([act]) => act === "move")).toContainEqual(["move", 5, 0]);
    expect(short?.slice(-2)).toEqual([["move", 5, 8], ["drop", 272]]);
    expect(tap).toEqual([["fingers", [[7, 8]]], ["rest", 60], ["fingers", [[7, 8]]], ["fingers", []]]);
    expect(swipe).toEqual([["fingers", [[0, 0]]], ["rest", 16], ["fingers", [[20, 0]]], ["rest", 16], ["fingers", [[40, 0]]], ["fingers", []]]);
    expect(pinch).toEqual([["move", 3, 4], ["pinch", 2, 300]]);
    sway.close();
});

test("what the helper refuses is said in its words, and it goes on", async () => {
    const { screen, asked, sway } = await withHelper();
    await expect(screen.key("Escape")).rejects.toThrow("the compositor took the keyboard away");
    await screen.key("Return");
    const watch = await screen.watchChanges?.();
    const patience = { noneMs: 700, quietMs: 80, movingMs: 300 };
    expect(await watch?.wait(patience)).toBe("settled");
    expect(watch?.shown?.()).toBeUndefined();
    // It hears on, so a second wait answers for what is drawn from now on.
    expect((await asked()).slice(-3).map(({ do: what }) => what)).toEqual(["arm", "settle", "arm"]);
    expect((await asked()).at(-2)).toEqual({ do: "settle", ...patience });
    // Asked for the picture it settled as, it comes with the answer.
    expect(await watch?.wait(patience, () => ({ width: 64, height: 36 }))).toBe("settled");
    expect((await asked()).at(-2)).toEqual({ do: "settle", ...patience, to: [64, 36] });
    const seen = watch?.shown?.();
    expect([seen?.area, seen?.shown.width, seen?.shown.data.length]).toEqual([{ x: 0, y: 0, width: 7680, height: 2160 }, 64, 64 * 36 * 3]);
    sway.close();
});

test("one agent's wait holds up nobody's press, and two that wait at once hear of their own parts", async () => {
    const { screen, askers, sway } = await withHelper();
    const first = await screen.watchChanges?.({ x: 0, y: 0, width: 10, height: 10 });
    const second = await screen.watchChanges?.({ x: 50, y: 0, width: 10, height: 10 });
    const held = first?.wait({ noneMs: 60_000, quietMs: 80, movingMs: 300 }).catch(() => "ended with its helper");
    await screen.click({ x: 5, y: 6 }, "left");
    expect(await second?.wait({ noneMs: 700, quietMs: 80, movingMs: 300 })).toBe("settled");
    const [[, one], [, other], ...rest] = (await askers()) as [[string, number], [string, number], ...[string, number][]];
    const acting = rest.find(([what]) => what === "pointer")?.[1];
    expect(new Set([one, other, acting]).size).toBe(3);
    expect(rest.filter(([what]) => what === "settle" || what === "arm").map(([, by]) => by).sort()).toEqual([one, other, other].sort());
    // Given back, twice or not, it is the next one's.
    second?.close();
    second?.close();
    const third = await screen.watchChanges?.();
    expect((await askers()).at(-1)).toEqual(["arm", other]);
    third?.close();
    closeHands();
    expect(await held).toBe("ended with its helper");
    sway.close();
});

test("where the helper does not start, sway moves the pointer, and typing says why nothing can", async () => {
    const sway = await fakeSway(OUTPUTS);
    const dir = fakeTools({ ic: `echo "ic: unrecognized subcommand 'hands'" >&2; exit 2` });
    stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    const screen = desktop({ hands: [join(dir, "ic"), "os", "hands"] });
    await screen.click({ x: 0, y: 0 }, "left");
    expect(sway.trips).toHaveLength(1);
    expect(await screen.look?.(undefined, (size) => size)).toBeUndefined();
    await expect(screen.type("hi")).rejects.toThrow("unrecognized subcommand 'hands'");
    sway.close();
});
