import { z } from "zod";
import { decodePng, type Pixels } from "../png.js";
import type { Rect } from "../types.js";
import { readHistory } from "./history-tool.js";
import type { KeptScreen, Moment, Past } from "./kept.js";
import { framed } from "./sheet.js";
import { tellPast, worthALook } from "./tell.js";

/* "An error flashed up a minute ago": what an agent is told of the last minutes, and that it finds the moment in it. */

const NOW = Date.parse("2027-01-02T12:00:00Z");

const moment = (number: number, secondsAgo: number, more: Partial<Moment> = {}): Moment => ({
    number,
    ago: secondsAgo * 1000,
    screen: 0,
    part: [0, 0, 64, 64],
    share: 2,
    app: "intentic",
    title: "Chat",
    ...more,
});

const past = (moments: readonly Moment[], more: Partial<Past> = {}): Past => ({
    since: 300_000,
    size: 1,
    screens: [{ called: "DP-1", x: 0, y: 0, width: 1920, height: 1080 }],
    moments: [...moments],
    gaps: [],
    ...more,
});

const error = moment(7, 61, { part: [640, 384, 576, 192], share: 60, lasted: 1_800 });
const typing = Array.from({ length: 30 }, (_, at) => moment(20 + at, 50 - at, at % 2 === 0 ? { lasted: 500 } : {}));
const page = moment(3, 200, { part: [0, 0, 1920, 1080], share: 900, title: "Mail" });

test("a message that came and went is told as one, and typing and the caret are only counted", () => {
    const { text, shown } = tellPast(past([page, error, ...typing]), { now: NOW, from: 300_000, to: 0 });
    expect(shown.map(({ number }) => number)).toEqual([3, 7]);
    expect(text).toContain("576×192 at (640, 384) changed, and was as before after 1.8 s.");
    expect(text).toContain("And 30 small changes");
    expect(text).toContain('In front: "Mail" (intentic).');
});

test("what blinks in one place is no message, however often", () => {
    const spinner = Array.from({ length: 9 }, (_, at) => moment(at + 1, 100 - at, { share: 20, lasted: 400 }));
    expect(worthALook([...spinner, error]).map(({ number }) => number)).toEqual([7]);
});

test("the list is cut to the time that was asked for, and a screen that stood still is said to have", () => {
    const { text, shown } = tellPast(past([page, error]), { now: NOW, from: 60_000, to: 10_000 });
    expect(shown).toEqual([]);
    expect(text).toContain("it showed moment #7 all along");
});

test("a time nothing was kept says why, and since when", () => {
    const gaps = [
        { screen: "DP-1", why: "locked", from: 90_000, end: 30_000 },
        { screen: "DP-1", why: "private", from: 5_000 },
    ];
    const { text } = tellPast(past([page], { gaps }), { now: NOW, from: 300_000, to: 0 });
    expect(text).toMatch(/Nothing kept of DP-1 from \d\d:58:30 to \d\d:59:30: the screen was locked\./);
    expect(text).toMatch(/from \d\d:59:55 on: a private window was on it\./);
});

test("a cell shows the change with what is around it, inside the screen and in the cell's own shape", () => {
    const screen = { width: 1920, height: 1080 };
    const small = framed([0, 1016, 64, 64], screen);
    expect(small).toEqual({ x: 0, y: 1080 - small.height, width: 573, height: 358 });
    expect(framed([0, 0, 1920, 1080], screen)).toEqual({ x: 0, y: 0, ...screen });
});

const AnswerSchema = z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional() })) });

const kept = (moments: readonly Moment[]) => {
    const asked: (Rect | undefined)[] = [];
    const screen: KeptScreen = {
        past: async () => past(moments),
        picture: async (_moment, region): Promise<Pixels> => {
            asked.push(region);
            const { width, height } = region ?? { width: 1920, height: 1080 };
            return { width, height, data: new Uint8Array(width * height * 3).fill(200) };
        },
    };
    const read = async (ask: Parameters<typeof readHistory>[1]) => {
        const { content } = AnswerSchema.parse(await readHistory(screen, ask, NOW));
        const picture = content.find(({ data }) => data !== undefined)?.data;
        const { width = 0, height = 0 } = picture === undefined ? {} : decodePng(Buffer.from(picture, "base64"));
        return { text: content[0]?.text ?? "", size: [width, height] };
    };
    return { read, asked };
};

test("without a moment it answers the list and one picture of the most telling ones", async () => {
    const { read, asked } = kept([page, error, ...typing]);
    const { text, size } = await read({});
    expect(text).toContain("#7 ");
    expect(size).toEqual([724, 224]);
    expect(asked).toHaveLength(2);
    expect((await kept(typing).read({})).size).toEqual([0, 0]);
});

test("a moment is shown whole, shrunk to what a model reads, and a region of it at its own size", async () => {
    const { read, asked } = kept([page, error, moment(8, 59)]);
    const whole = await read({ moment: 7 });
    expect(whole.size).toEqual([1429, 804]);
    expect(whole.text).toContain("until 2.0 s later, when #8 came. Before it: #3.");
    expect((await read({ moment: 7, region: [1800, 1000, 400, 400] })).size).toEqual([120, 80]);
    expect(asked.at(-1)).toEqual({ x: 1800, y: 1000, width: 120, height: 80 });
});

test("a moment that is gone, a region beside the screen and a time that runs backwards are refused in words", async () => {
    const { read } = kept([page]);
    await expect(read({ moment: 99 })).rejects.toThrow(/no moment #99/);
    await expect(read({ moment: 3, region: [5000, 0, 10, 10] })).rejects.toThrow(/outside the screen, which is 1920×1080/);
    await expect(read({ from: 10, to: 60 })).rejects.toThrow(/further back/);
});
