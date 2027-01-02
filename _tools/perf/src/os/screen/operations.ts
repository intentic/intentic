import { setTimeout as sleep } from "node:timers/promises";
import { type Desktop, ElementRefs, FrameLog, type WindowInfo } from "@intentic/desktop-automation";
import { type ScreenGate, screenTools } from "@intentic/desktop-automation/screen-tools";
import { z } from "zod";
import type { Run } from "./readings.js";
import type { Stage } from "./stage.js";

/* EVERY WAY AN AGENT SEES A SCREEN, one operation each, called as the machine agent and the sandbox call them: from the
   tool's arguments to the answer as it leaves for the agent. Each checks that the answer shows what it should. */

export interface Seat {
    readonly stage: Stage;
    readonly screen: Desktop;
    readonly tools: ReturnType<typeof screenTools<undefined>>;
    readonly frames: FrameLog;
}

export interface Operation {
    readonly name: string;
    readonly about: string;
    /** How many of the asked runs it takes; slow ones take fewer. */
    readonly share: number;
    readonly before?: (seat: Seat) => Promise<void>;
    readonly run: (seat: Seat) => Promise<Run>;
}

export const seatOn = (stage: Stage, screen: Desktop): Seat => {
    const frames = new FrameLog();
    const gate: ScreenGate<undefined> = { drive: () => undefined };
    const tools = screenTools(
        { open: async () => await Promise.resolve({ screen }), frames, refs: new ElementRefs(), pointerTool: "device", place: "this device", displays: true, readsClipboard: false },
        gate,
    );
    return { stage, screen, tools, frames };
};

interface Said {
    readonly text: string;
    readonly pictures: readonly Buffer[];
    readonly bytes: number;
    readonly tokens: number;
}

// A model pays about a token for 750 pixels of a picture and for four characters of text.
const PIXELS_A_TOKEN = 750;
const SIGNS_A_TOKEN = 4;

const heard = (answer: Record<string, unknown>): Said => {
    // SAFETY: a tool's answer is an MCP result, whose content is a list of these two kinds.
    const content = answer["content"] as readonly ({ readonly type: "text"; readonly text: string } | { readonly type: "image"; readonly data: string })[];
    const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const pictures = content.flatMap((part) => (part.type === "image" ? [Buffer.from(part.data, "base64")] : []));
    const pixels = pictures.reduce((all, png) => all + png.readUInt32BE(16) * png.readUInt32BE(20), 0);
    return { text, pictures, bytes: JSON.stringify(answer).length, tokens: Math.ceil(text.length / SIGNS_A_TOKEN) + Math.ceil(pixels / PIXELS_A_TOKEN) };
};

const timed = async (call: () => Promise<Record<string, unknown>>, wrong: (said: Said) => string | undefined): Promise<Run> => {
    const from = performance.now();
    try {
        const answer = await call();
        // what crosses to the agent is the answer in words, so making it that is a part of the way
        const wire = JSON.stringify(answer);
        const ms = performance.now() - from;
        const said = heard(answer);
        return { ms, bytes: wire.length, tokens: said.tokens, failed: wrong(said) };
    } catch (error) {
        return { ms: performance.now() - from, bytes: 0, tokens: 0, failed: error instanceof Error ? error.message : String(error) };
    }
};

const needsPicture = ({ pictures, text }: Said): string | undefined => (pictures.length === 1 ? undefined : `no picture: ${text.slice(0, 120)}`);
const needsNone = ({ pictures }: Said): string | undefined => (pictures.length === 0 ? undefined : "a picture of a screen that did not change");

const TITLE = "Screen benchmark";
const PlaceSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

// The page's own window, whatever else is open beside it.
const windowOf = async (screen: Desktop): Promise<WindowInfo> => {
    const found = (await screen.windows()).find(({ title }) => title.startsWith(TITLE));
    if (found === undefined) {
        throw new Error("the page's window is not on the screen");
    }
    return found;
};

// Where a button of the page is in the newest whole picture. What the browser draws over the page counts: its bars.
const placeOf = async ({ stage, frames, screen }: Seat, button: string): Promise<[number, number]> => {
    const at = await stage.page(`(() => { const r = document.getElementById("${button}").getBoundingClientRect(); return [r.x + r.width / 2, outerHeight - innerHeight + r.y + r.height / 2, outerWidth, outerHeight]; })()`);
    const [x, y, across, down] = PlaceSchema.parse(at);
    const { bounds } = await windowOf(screen);
    const whole = await screen.frame();
    const shown = (frames.latest()?.width ?? whole.width) / whole.width;
    return [Math.round((bounds.x + (x * bounds.width) / across) * shown), Math.round((bounds.y + (y * bounds.height) / down) * shown)];
};

const wholeFirst = async ({ stage, tools }: Seat): Promise<void> => {
    await stage.page("stage.clear()");
    await sleep(250);
    await tools.screenshot.run({}, undefined);
};

const press = (name: string, about: string, button: string, wrong: (said: Said) => string | undefined): Operation => ({
    name,
    about,
    share: 0.4,
    before: wholeFirst,
    run: async (seat) => {
        const coordinate = await placeOf(seat, button);
        return await timed(async () => await seat.tools.pointer.run({ action: "left_click", coordinate }, undefined), wrong);
    },
});

const REGION: [number, number, number, number] = [200, 200, 480, 300];

export const OPERATIONS: readonly Operation[] = [
    {
        name: "screenshot",
        about: "the whole desktop",
        share: 1,
        run: async ({ tools }) => await timed(async () => await tools.screenshot.run({}, undefined), needsPicture),
    },
    {
        name: "screenshot-window",
        about: "one window, by its id",
        share: 1,
        run: async ({ tools, screen }) => {
            const window = (await windowOf(screen)).id;
            return await timed(async () => await tools.screenshot.run({ window }, undefined), needsPicture);
        },
    },
    {
        name: "screenshot-region",
        about: "a part of the last picture, closer",
        share: 1,
        before: wholeFirst,
        run: async ({ tools }) => await timed(async () => await tools.screenshot.run({ region: REGION }, undefined), needsPicture),
    },
    {
        name: "screenshot-moving",
        about: "the whole desktop with a video playing on it",
        share: 0.5,
        before: async (seat) => {
            await wholeFirst(seat);
            await seat.stage.page("stage.plays(true)");
            await sleep(200);
        },
        run: async ({ tools }) => await timed(async () => await tools.screenshot.run({}, undefined), needsPicture),
    },
    press("press-at-once", "a press that is answered at once, and the look after it", "at-once", needsPicture),
    press("press-late", "a press that is answered after 250 ms, and the look after it", "late", needsPicture),
    press("press-nothing", "a press that changes nothing, and the look after it", "nothing", needsNone),
    press("press-moves", "a press that starts a video, and the look after it", "moves", needsPicture),
];
