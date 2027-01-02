import { z } from "zod";
import { fitSize } from "../frames.js";
import { downscale, encodePng } from "../png.js";
import { DesktopError } from "../types.js";
import type { KeptScreen, Moment, Past } from "./kept.js";
import { sheetOf } from "./sheet.js";
import { clockAt, tellPast } from "./tell.js";

/* THE TOOL AN AGENT READS THE LAST FIVE MINUTES OF A SCREEN WITH: first a list of the moments with one picture of the most
   telling, then the moment it wants, whole or a part of it close up. */

const REACH_S = 300;

export const historyInput = z.object({
    moment: z.int().positive().optional().describe("A moment by its number from the list: what the whole screen showed then. Without one you get the list."),
    region: z
        .tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])
        .optional()
        .describe("With `moment`: [x, y, width, height] in the screen's own pixels, as the list gives places, to read small text at full size."),
    from: z.number().min(0).max(REACH_S).optional().describe("The list from this many seconds ago on. Default 300, which is all there is."),
    to: z.number().min(0).max(REACH_S).optional().describe("The list up to this many seconds ago. Default 0, now."),
});
type Ask = z.infer<typeof historyInput>;

const text = (said: string) => ({ type: "text", text: said }) as const;
const image = (pixels: Parameters<typeof encodePng>[0]) => ({ type: "image", data: encodePng(pixels).toString("base64"), mimeType: "image/png" }) as const;
const answer = (...content: readonly unknown[]) => ({ content, isError: false });

const neighbours = (past: Past, moment: Moment): string => {
    const same = past.moments.filter(({ screen }) => screen === moment.screen);
    const at = same.indexOf(moment);
    const [before, after] = [same[at - 1], same[at + 1]];
    const until = after === undefined ? "and still does" : `until ${((moment.ago - after.ago) / 1000).toFixed(1)} s later, when #${after.number} came`;
    return `${until}.${before === undefined ? "" : ` Before it: #${before.number}.`}`;
};

const show = async (kept: KeptScreen, past: Past, { moment: number, region }: Ask, now: number) => {
    const moment = past.moments.find((one) => one.number === number);
    const screen = moment === undefined ? undefined : past.screens[moment.screen];
    if (moment === undefined || screen === undefined) {
        throw new DesktopError(`There is no moment #${number}: it was more than five minutes ago, or never was. Call this without \`moment\` for the ones there are.`);
    }
    const [x, y, width, height] = region ?? [0, 0, screen.width, screen.height];
    const [left, top] = [Math.max(0, Math.floor(x)), Math.max(0, Math.floor(y))];
    const part = { x: left, y: top, width: Math.min(Math.ceil(width), screen.width - left), height: Math.min(Math.ceil(height), screen.height - top) };
    if (part.width <= 0 || part.height <= 0) {
        throw new DesktopError(`That region is outside the screen, which is ${screen.width}×${screen.height}.`);
    }
    const pixels = await kept.picture(moment.number, part);
    const size = fitSize(pixels.width, pixels.height);
    const shrunk = size.width < pixels.width ? ` Shown at ${size.width}×${size.height}; pass \`region\` in the screen's ${screen.width}×${screen.height} pixels to read small text.` : "";
    return answer(
        text(
            `Moment #${moment.number}: ${screen.called} showed this at ${clockAt(now, moment.ago)}, ${neighbours(past, moment)}${shrunk} This is the past: to click anything, take a screenshot of what is there now.`,
        ),
        image(downscale(pixels, size.width, size.height)),
    );
};

/** What the tool answers. */
export const readHistory = async (kept: KeptScreen, ask: Ask, now: number = Date.now()) => {
    const past = await kept.past();
    if (ask.moment !== undefined) {
        return await show(kept, past, ask, now);
    }
    const [from, to] = [(ask.from ?? REACH_S) * 1000, (ask.to ?? 0) * 1000];
    if (from <= to) {
        throw new DesktopError("`from` is further back than `to`: from 120 to 30 is what was there between two minutes and half a minute ago.");
    }
    const { text: told, shown } = tellPast(past, { now, from, to });
    const sheet = await sheetOf(kept, past, shown);
    const more = shown.length === 0 ? "" : "\nPicture: the moments most worth a look by their numbers, what changed then outlined. Pass one as `moment` for the whole screen.";
    return answer(text(`${told}${more}`), ...(sheet === undefined ? [] : [image(sheet)]));
};
