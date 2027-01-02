import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import { describeInput, INPUT_ACTIONS, type InputCall, keyboardText, MAX_UNTIL_MS, perform } from "./actions.js";
import { actOnElement, assertActValue, assertWindowId, listElements } from "./elements.js";
import { defaultFrame, type FrameLog, type ImageLimits, keepPicture, type Picture, regionOf, type Shot, shoot, takePicture, toImage } from "./frames.js";
import { markedShot } from "./marks.js";
import { crop, encodePng } from "./png.js";
import { pictureOnceSettled, settlePicture, waitUntil } from "./settle.js";
import { type ChangeWatch, type Desktop, DesktopError, type DisplayInfo, type Patience, type Rect } from "./types.js";
import { describeDisplays, describePart, describeShot, type ElementRefs, frameName, pointingFor, regionFor, reshootRegion, type ScreenshotTarget, viewFrame } from "./view.js";

/* THE SCREEN TOOLS an agent drives a desktop with: screenshot, the window list, focus, the clipboard, a window's controls,
   and the pointer and keyboard. One implementation for the sandbox's own desktop and for a person's computer, which had
   been written twice (2026-12-21). A seat says which desktop, what of it has been shown, and the few words that differ; a
   gate says what is allowed. Each tool here is its arguments and what a call does: its name, its description and where it
   stands in the listing are the surface's that publishes it. */

/** The desktop the tools drive, and what an agent has been shown of it. */
export interface ScreenSeat {
    /** The desktop for one call, asked for once the gate has let it through; `note` is said with every screenshot of it. */
    readonly open: () => Promise<{ readonly screen: Desktop; readonly note?: string }>;
    readonly frames: FrameLog;
    readonly refs: ElementRefs;
    /** What the tool that points and clicks is called here. */
    readonly pointerTool: string;
    /** The desktop as a sentence names it: "this device". */
    readonly place: string;
    /** Whether it can have several monitors, each worth a closer look of its own. */
    readonly displays: boolean;
    /** Whether a clipboard read answers with the text; without it, only how much there is. */
    readonly readsClipboard: boolean;
    /** Waits for the screen to come to rest after an action; false where it could not tell, and screenshots are compared instead. */
    readonly settled?: () => Promise<boolean>;
}

/** What a caller may do with the desktop. Each check throws its refusal, before anything is looked at or moved. */
export interface ScreenGate<Ctx> {
    readonly look?: (ctx: Ctx) => void;
    /** Asked before anything is changed, and before a `wait`, which changes nothing. */
    readonly drive: (ctx: Ctx, use: "input" | "wait") => void;
    /** Text about to be typed, pasted or set into a field. */
    readonly typed?: (text: string, ctx: Ctx) => void;
    /** A key combination about to be pressed. */
    readonly pressed?: (combo: string, ctx: Ctx) => void;
    /** Everything is checked and nothing has moved yet: where the person at the screen is told, and may hold it. */
    readonly acting?: () => Promise<void>;
    /** Said in place of an action's screenshot, to a caller that may act and not see. */
    readonly unseen?: (ctx: Ctx) => string | undefined;
}

// An MCP tool's result.
type Answer = Record<string, unknown>;

const said = (text: string): Answer => ({ content: [{ type: "text", text }], isError: false });

const screenTool = <Schema extends z.ZodType, Ctx>(input: Schema, run: (args: z.output<Schema>, ctx: Ctx) => Promise<Answer>) => ({ input, run });

// A pixel pair, as the model is shown it and as the desktop takes it. Exactly two numbers.
const point = z.tuple([z.number(), z.number()]);

// A non-empty string: "" would reach the desktop as a lookup that cannot succeed, and whose failure says nothing about
// what went wrong.
const required = z.string().min(1);

// How many identical confirming screenshots in a row are answered in words before the pixels are sent again: the
// agent saw the image one call ago, but a run of "unchanged" should not leave it reasoning from memory for long.
const MAX_UNCHANGED = 2;

type Opened = Awaited<ReturnType<ScreenSeat["open"]>>;

const WHOLE_DESKTOP: ScreenshotTarget = { kind: "desktop" };

// A screenshot as the agent receives it: what it shows and how to read it, a marked one's legend, then the image. A
// whole-desktop shot also places each display in it, which is how an agent on a wide multi-monitor desk finds the one to
// look closer at.
const shotContent = async (
    seat: ScreenSeat,
    { screen, note }: Opened,
    shot: Shot,
    what: string,
    whole: boolean,
    legend?: string,
    displaysPromise?: Promise<DisplayInfo[]>,
): Promise<unknown[]> => {
    seat.frames.sent();
    // the display layout only annotates the shot; a desktop that cannot list it still sends the picture
    const displays = whole && seat.displays ? await (displaysPromise ?? screen.displays().catch(() => [])) : [];
    const placed = displays.length > 1 ? ` Displays: ${describeDisplays(displays, shot.frame)}.` : "";
    return [
        { type: "text", text: `${describeShot(shot, what)}${placed}${note === undefined ? "" : ` ${note}`}${legend === undefined ? "" : `\n${legend}`}` },
        { type: "image", data: shot.png.toString("base64"), mimeType: "image/png" },
    ];
};

interface ArmedWatch {
    readonly regionResolved: boolean;
    readonly region: Rect | undefined;
    readonly watch: ChangeWatch | undefined;
}

// What came before a look that nothing was done for: there is no change to wait for.
const NOTHING_DONE = "nothing done";

// Arms an event-driven change watch (X11 XDamage, sway's own word on Intentic OS) for the region the confirming look will capture, right before
// an action executes so a sub-millisecond paint is never missed. No-op when the caller cannot see the screen.
const armWatch = async (screen: Desktop, log: FrameLog, unseen: string | undefined): Promise<ArmedWatch> => {
    // Check `in` before reading: unstubbed<Desktop> proxies return a throwing stub on any absent optional property.
    if (unseen !== undefined || !("watchChanges" in screen) || screen.watchChanges === undefined) {
        return { regionResolved: false, region: undefined, watch: undefined };
    }
    const region = await reshootRegion(screen, log);
    const watch = await screen.watchChanges(region).catch(() => undefined);
    return { regionResolved: true, region, watch };
};

// The part of the screen the newest screenshot showed, once what was done to it has shown.
const lookAfter = async (seat: ScreenSeat, { screen }: Opened, armed: ArmedWatch | typeof NOTHING_DONE | undefined): Promise<Picture> => {
    if (armed === NOTHING_DONE) {
        return await takePicture(screen, await reshootRegion(screen, seat.frames));
    }
    const picture = armed?.watch === undefined ? undefined : await pictureOnceSettled(screen, seat.frames, armed.region, armed.watch);
    if (picture !== undefined) {
        return picture;
    }
    const target = armed?.regionResolved === true ? armed.region : await reshootRegion(screen, seat.frames);
    if ((await seat.settled?.()) !== true) {
        const settled = await settlePicture(screen, seat.frames, target);
        if (settled.picture !== undefined) {
            return settled.picture;
        }
    }
    return await takePicture(screen, target);
};

// From here on a part is read from the screen once more, at its own size: shrunk with the whole, its small text is lost.
const SHRUNK_TOO_FAR = 1.5;
// And at most this large: a third of what a whole picture costs.
const PART_LIMITS: ImageLimits = { maxEdge: 1_000, maxPixels: 380_000 };

// The answer where only a small part changed: that part alone, which is a fraction of what the whole picture costs the model
// and is easier to read. Undefined where the whole is what there is to send.
const partAnswer = async ({ frames }: ScreenSeat, { screen }: Opened, picture: Picture): Promise<unknown[] | undefined> => {
    const [latest, part] = [frames.latest(), frames.changedPart(picture)];
    if (latest === undefined || part === undefined) {
        return undefined;
    }
    const region = regionOf(latest, part);
    const shown = latest.region.width / latest.width >= SHRUNK_TOO_FAR ? (await takePicture(screen, region, PART_LIMITS)).shown : crop(picture.shown, part);
    const { whole, frame } = frames.patch(picture, part, region, shown);
    return [
        { type: "text", text: describePart(whole, part, frame) },
        { type: "image", data: encodePng(shown).toString("base64"), mimeType: "image/png" },
    ];
};

// The look an action answers with: the same part of the screen the newest screenshot showed, or a sentence instead when
// not one pixel of it changed (which is itself the news: the click did nothing visible). Encoding is deferred until an
// image will actually be sent, so an unchanged confirming look pays zero PNG compression.
const confirmingLook = async (seat: ScreenSeat, opened: Opened, done: string, unseen: string | undefined, armed: ArmedWatch | typeof NOTHING_DONE | undefined): Promise<Answer> => {
    if (unseen !== undefined) {
        return said(`${done} ${unseen}`);
    }
    const picture = await lookAfter(seat, opened, armed);
    const part = await partAnswer(seat, opened, picture);
    if (part !== undefined) {
        return { content: [{ type: "text", text: done }, ...part], isError: false };
    }
    const { frame, pixels, unchanged } = keepPicture(seat.frames, picture);
    if (unchanged && seat.frames.unchangedStreak() <= MAX_UNCHANGED) {
        return said(
            `${done} The screen did not change: screenshot ${frame.id} is still exactly what it shows, so its coordinates still hold. If something should have happened, it did not, or it is still to come.`,
        );
    }
    const shot: Shot = { frame, png: encodePng(pixels), unchanged };
    return { content: [{ type: "text", text: done }, ...(await shotContent(seat, opened, shot, "the same part of the screen as before", false))], isError: false };
};

const screenshotInput = (seat: ScreenSeat) => {
    const every = z.object({
        display: z.int().positive().optional().describe("One monitor, numbered as a whole-desktop screenshot lists them (1 is the first)."),
        window: required.optional().describe("One window, by its id from list_windows."),
        region: z
            .tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])
            .optional()
            .describe("[x, y, width, height] in pixels of the latest screenshot: zoom in on that part of it."),
        frame: required.optional().describe("The id of the screenshot `region` was read off, needed where two are current."),
        marks: z
            .boolean()
            .optional()
            .describe(
                `Draw a numbered box on each control of the window (\`window\`, or the focused one) and list \`[n] role "name" ref=…\` for each: refs that ${seat.pointerTool} (\`element\`) and ui_act take. Needs the same element reader as ui_elements; without one the screenshot comes unmarked, saying why.`,
            ),
    });
    // SAFETY: `display` is optional, so what the schema without it lets through is also what the full one describes.
    const offered = seat.displays ? every : (every.omit({ display: true }) as unknown as typeof every);
    return offered.refine((args) => [args.display, args.window, args.region].filter((value) => value !== undefined).length <= 1, {
        error: `Pass at most one of ${seat.displays ? "display, " : ""}window and region: each names a different part of the screen.`,
    });
};

// Which part of the screen a screenshot call names.
const targetOf = ({ display, window, region, frame }: z.output<ReturnType<typeof screenshotInput>>): ScreenshotTarget => {
    if (display !== undefined) {
        return { kind: "display", index: display };
    }
    if (window !== undefined) {
        return { kind: "window", id: window };
    }
    return region === undefined ? WHOLE_DESKTOP : { kind: "region", rect: { x: region[0], y: region[1], width: region[2], height: region[3] }, frame };
};

// Looking at the screen and at the windows on it, which changes nothing.
const lookTools = <Ctx>(seat: ScreenSeat, gate: ScreenGate<Ctx>) => ({
    screenshot: screenTool(screenshotInput(seat), async (args, ctx: Ctx) => {
        gate.look?.(ctx);
        const opened = await seat.open();
        const target = targetOf(args);
        const whole = target === WHOLE_DESKTOP;
        // Start listing monitors in parallel with capturing the whole desktop instead of waiting until after PNG encoding.
        const displaysPromise = whole && seat.displays ? opened.screen.displays().catch(() => []) : undefined;
        const { region, what } = await regionFor(opened.screen, seat.frames, target);
        const { shot, legend } =
            args.marks === true
                ? await markedShot(opened.screen, seat.frames, seat.refs, target, region, seat)
                : { shot: await shoot(opened.screen, seat.frames, region), legend: undefined };
        return { content: await shotContent(seat, opened, shot, what, whole, legend, displaysPromise), isError: false };
    }),
    // For choosing between things, so it is rendered for reading rather than as JSON: the model picks by title, and the id
    // it needs to pass back is right there. Places are in the pixels of the screenshot the agent reads them against.
    list_windows: screenTool(z.object({}), async (_args, ctx: Ctx) => {
        gate.look?.(ctx);
        const { screen, note } = await seat.open();
        // Overlap defaultFrame with windows() when no screenshot has been taken yet.
        const pendingFrame = seat.frames.latest() === undefined ? defaultFrame(screen).catch(() => undefined) : undefined;
        const windows = await screen.windows();
        if (windows.length === 0) {
            return said(`No windows are open on ${seat.place}.${note === undefined ? "" : ` ${note}`}`);
        }
        const frame = (await pendingFrame) ?? (await viewFrame(screen, seat.frames));
        const rows = windows.map((window) => {
            const at = toImage(frame, window.bounds);
            return `${window.focused ? "* " : "  "}[${window.id}] ${window.app}, ${window.title}  (${at.width}×${at.height} at ${at.x},${at.y})`;
        });
        return said(
            [
                `${windows.length} window${windows.length === 1 ? "" : "s"} (* = focused). Pass the id in brackets to focus_window, ui_elements or screenshot. Sizes and places are pixels in ${frameName(frame)}.`,
                ...rows,
            ].join("\n"),
        );
    }),
});

// A window's controls by name, read and acted on through its accessibility tree.
const elementTools = <Ctx>(seat: ScreenSeat, gate: ScreenGate<Ctx>) => ({
    ui_elements: screenTool(
        z.object({
            window: required.optional().describe("The window's id from list_windows. Default: the one with the keyboard."),
            query: required.optional().describe("Only elements whose role, name or value contains this (case-insensitive), labels included."),
        }),
        async (query, ctx: Ctx) => {
            gate.look?.(ctx);
            return said(await listElements((await seat.open()).screen, query, seat.refs, seat.frames, seat));
        },
    ),
    ui_act: screenTool(
        z.object({
            element: required.describe("The element's ref from the latest ui_elements or marked screenshot, like kd12."),
            action: z.enum(["invoke", "set_value", "toggle", "expand", "collapse", "select", "focus"]),
            value: z.string().optional().describe("The text set_value writes; required for set_value."),
        }),
        async (call, ctx: Ctx) => {
            gate.drive(ctx, "input");
            assertActValue(call);
            if (call.action === "set_value" && call.value !== undefined) {
                gate.typed?.(call.value, ctx);
            }
            const opened = await seat.open();
            const unseen = gate.unseen?.(ctx);
            let armed: ArmedWatch | undefined;
            try {
                const done = await actOnElement(opened.screen, call, seat.refs, async () => {
                    await gate.acting?.();
                    armed = await armWatch(opened.screen, seat.frames, unseen);
                });
                return await confirmingLook(seat, opened, done, unseen, armed);
            } finally {
                armed?.watch?.close();
            }
        },
    ),
});

// One thing the pointer or the keyboard does.
const inputStep = {
    action: z.enum(INPUT_ACTIONS),
    coordinate: point.optional(),
    element: required.optional(),
    to: point.optional(),
    via: z.array(point).max(20).optional(),
    holding: z.array(z.enum(["ctrl", "shift", "alt", "super"])).optional(),
    text: z.string().optional(),
    direction: z.enum(["up", "down", "left", "right"]).optional(),
    amount: z.number().positive().optional(),
    scale: z.number().positive().optional(),
    ms: z.number().optional(),
    until: z.enum(["change", "still"]).optional(),
    region: z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]).optional(),
};

// The most one call does: what goes wrong in the middle of it is seen no sooner than at its end.
const MAX_STEPS = 16;

const pointerInput = z.object({
    ...inputStep,
    coordinate: inputStep.coordinate.describe("[x, y] in pixels of the latest screenshot; every pointer action needs this or `element`."),
    element: inputStep.element.describe("An element ref from ui_elements or a marked screenshot, pointed at instead of a coordinate: exact, wherever the element now is."),
    frame: required
        .optional()
        .describe(
            "The id of the screenshot the coordinate was read off: say it always, and it is needed where two are current (an action that changed a small part answers with that part alone). Refused if a newer one was taken since, rather than clicking where the screen used to be.",
        ),
    to: inputStep.to.describe("[x, y] a left_click_drag or a swipe ends at."),
    via: inputStep.via.describe("Places a drag or a swipe goes through on its way to `to`."),
    holding: inputStep.holding.describe('Keys held during a click, a drag or a scroll: ["ctrl"] adds to a selection, and zooms with a scroll.'),
    text: inputStep.text.describe('The text to type, or the key combination to press: "Return", "ctrl+c", "alt+Tab", "super+e".'),
    direction: inputStep.direction.describe("Scroll direction. Default down."),
    amount: inputStep.amount.describe("Wheel notches to scroll, or a part of one, like 0.2. Default 3."),
    scale: inputStep.scale.describe("How far a pinch goes: 2 is twice as large, 0.5 half."),
    ms: inputStep.ms.describe(
        `How long: a wait (default 400, maximum 10000; with \`until\` the longest to wait, default 15000, maximum ${MAX_UNTIL_MS}), a button or a finger held down (a long press is about 800), a drag held over its end, a swipe (default 250).`,
    ),
    until: inputStep.until.describe(
        'action "wait": end as soon as the screen changes from the latest screenshot, or changes further after the step before it in this call ("change": an answer, a page, a dialog comes), or once nothing on it moves any more ("still": a spinner or progress bar is done). One call instead of looking again and again.',
    ),
    region: inputStep.region.describe(
        'action "wait" with `until`: only this part counts, [x, y, width, height] in pixels of the latest screenshot. Leaves out a clock or a video beside it.',
    ),
    next: z
        .array(z.object(inputStep))
        .max(MAX_STEPS - 1)
        .optional()
        .describe(
            "More steps done right after this one in the same call, each with the fields above and read in the same screenshot: click a field, type, Tab, type, Return. The screen is given a moment to react between them. It stops at the first that fails and says which.",
        ),
});

interface ScreenWait {
    readonly frame: string | undefined;
    // The digest of what the agent saw last, where that is what a change is from; the screen as it now is otherwise.
    readonly before: string | undefined;
    readonly withinMs: number;
}

// Waits for the screen itself, and says whether it came.
const waitForScreen = async (seat: ScreenSeat, { screen }: Opened, call: InputCall, { frame, before, withinMs }: ScreenWait): Promise<string> => {
    const { until = "change", region, ms = MAX_UNTIL_MS / 3 } = call;
    const maxMs = Math.min(Math.max(0, ms), MAX_UNTIL_MS, Math.max(0, withinMs));
    const part =
        region === undefined
            ? undefined
            : regionOf(seat.frames.resolve(frame) ?? (await defaultFrame(screen)), { x: region[0], y: region[1], width: region[2], height: region[3] });
    const from = Date.now();
    const came = await waitUntil(screen, part ?? (await reshootRegion(screen, seat.frames)), { until, maxMs, before: part === undefined ? before : undefined });
    const took = `${((Date.now() - from) / 1000).toFixed(1)} s`;
    if (until === "still") {
        return came ? `The screen is still (${took}).` : `Something on the screen was still moving after ${took}.`;
    }
    return came ? `The screen changed (${took}).` : `Nothing changed within ${took}.`;
};

// What the gate is asked before a pointer or keyboard call; which coordinate the action needs, and whether it is on the
// screen, is perform's to answer.
const judged = async <Ctx>(gate: ScreenGate<Ctx>, input: InputCall, ctx: Ctx): Promise<void> => {
    if (input.action === "wait") {
        return gate.drive(ctx, "wait");
    }
    gate.drive(ctx, "input");
    if (input.action === "key") {
        gate.pressed?.(keyboardText("key", input.text), ctx);
    }
    if (input.action === "type") {
        gate.typed?.(keyboardText("type", input.text), ctx);
    }
};

// What a screen is given to react to one step before the next: a menu opens within a frame or two, and a step that changes
// nothing (a key that only moves the focus somewhere unseen) costs the first of them whole.
const REACTS_WITHIN_MS = 250;
const STEP_PATIENCE: Patience = { noneMs: REACTS_WITHIN_MS, quietMs: 50, movingMs: REACTS_WITHIN_MS };
// Where the desktop does not say what is drawn.
const REACTS_BLIND_MS = 150;
// No step is begun later than this: whoever asked waits for no more than the two minutes of a call.
const STEPS_WITHIN_MS = 60_000;

interface Doing {
    readonly unseen: string | undefined;
    readonly acting: () => Promise<void>;
    readonly perform: (step: InputCall) => Promise<string | undefined>;
    // Waits for the screen itself, and says whether it came.
    readonly waiting: (step: InputCall, turn: { readonly first: boolean; readonly withinMs: number }) => Promise<string>;
}

// Does the steps one after another, and looks once, at the end or where one of them failed.
const takeSteps = async (seat: ScreenSeat, opened: Opened, steps: readonly InputCall[], { unseen, acting, perform: act, waiting }: Doing): Promise<Answer> => {
    const started = Date.now();
    const done: string[] = [];
    for (const [index, step] of steps.entries()) {
        const last = index === steps.length - 1;
        if (step.action === "wait") {
            if (step.until === undefined) {
                await act(step);
                done.push(describeInput(step));
            } else {
                done.push(await waiting(step, { first: index === 0, withinMs: STEPS_WITHIN_MS - (Date.now() - started) }));
            }
            if (last) {
                return await confirmingLook(seat, opened, done.join(" "), unseen, NOTHING_DONE);
            }
            continue;
        }
        let armed: ArmedWatch | undefined;
        try {
            try {
                if (Date.now() - started > STEPS_WITHIN_MS) {
                    throw new DesktopError(`the steps before it took ${Math.round((Date.now() - started) / 1_000)} s, and no more is begun after that.`);
                }
                await acting();
                armed = await armWatch(opened.screen, seat.frames, unseen);
                const caveat = await act(step);
                done.push([describeInput(step), ...(caveat === undefined ? [] : [caveat])].join(" "));
            } catch (error) {
                if (index === 0) {
                    throw error;
                }
                const failed = `Step ${index + 1} of ${steps.length} (${step.action}) failed: ${errorMessage(error)}${last ? "" : " Nothing after it was done."} Before it: ${done.join(" ")}`;
                return { ...(await confirmingLook(seat, opened, failed, unseen, NOTHING_DONE)), isError: true };
            }
            if (last) {
                return await confirmingLook(seat, opened, done.join(" "), unseen, armed);
            }
            await (armed.watch === undefined ? sleep(REACTS_BLIND_MS) : armed.watch.wait(STEP_PATIENCE).catch(() => undefined));
        } finally {
            armed?.watch?.close();
        }
    }
    throw new DesktopError("There is no step to do.");
};

// The desktop's hands: its pointer and keyboard, its windows' focus, its clipboard.
const handTools = <Ctx>(seat: ScreenSeat, gate: ScreenGate<Ctx>) => ({
    pointer: screenTool(pointerInput, async ({ frame, next = [], ...first }, ctx: Ctx) => {
        const steps: readonly InputCall[] = [first, ...next];
        // All of them before any is done: what is refused in the middle would leave the rest of it half done.
        for (const step of steps) {
            await judged(gate, step, ctx);
        }
        const opened = await seat.open();
        const unseen = gate.unseen?.(ctx);
        const pointing = pointingFor(opened.screen, seat.frames, frame, seat.refs);
        return await takeSteps(seat, opened, steps, {
            unseen,
            acting: async () => await gate.acting?.(),
            waiting: async (step, { first: atOnce, withinMs }) =>
                await waitForScreen(seat, opened, step, { frame, withinMs, before: atOnce ? seat.frames.latest()?.digest : undefined }),
            perform: async (step) => await perform(opened.screen, step, pointing),
        });
    }),
    // Focus is the precondition for typing, so this reports what it left focused rather than answering "ok": a focus that
    // silently did not take is the most confusing way for a GUI sequence to go wrong.
    focus_window: screenTool(z.object({ id: required }), async ({ id }, ctx: Ctx) => {
        gate.drive(ctx, "input");
        assertWindowId(id);
        const { screen } = await seat.open();
        // Focus decides where the person's own typing lands, so it is input like a click: shown, and held by a local pause.
        await gate.acting?.();
        await screen.focusWindow(id);
        // a listing that fails after the focus landed leaves the answer naming the window by its id
        const focused = (await screen.windows().catch(() => [])).find((window) => window.focused);
        return said(focused === undefined ? `Asked ${seat.place} to focus window ${id}.` : `Focused: ${focused.app}, ${focused.title}. Typing now goes here.`);
    }),
    clipboard: screenTool(
        // `text` is required by the write and meaningless to the read, so it rides as a rule on the object rather than
        // splitting into two schemas: a union would publish `anyOf` at the root, not the `type: "object"` an MCP client
        // expects.
        z
            .object({ action: z.enum(["read", "write"]), text: required.optional().describe("The text to put on the clipboard (write).") })
            .refine((args) => args.action !== "write" || args.text !== undefined, {
                error: `"text" is what a write puts on the clipboard, a write without it would clear it, which read/write cannot express.`,
                path: ["text"],
            }),
        async ({ action, text }, ctx: Ctx) => {
            if (action === "write" && text !== undefined) {
                gate.drive(ctx, "input");
                // Pasted into a terminal it runs, so it is held to the same rule as typing it.
                gate.typed?.(text, ctx);
                const { screen } = await seat.open();
                // What the person pastes next is what this puts there, so it is shown and held by a local pause like any input.
                await gate.acting?.();
                await screen.writeClipboard(text);
                return said(`Put ${text.length} characters on the clipboard of ${seat.place}.`);
            }
            gate.look?.(ctx);
            const held = await (await seat.open()).screen.readClipboard();
            if (held === "") {
                return said("The clipboard is empty.");
            }
            return said(seat.readsClipboard ? held : `The clipboard holds ${held.length} character${held.length === 1 ? "" : "s"}. Its content is never read back.`);
        },
    ),
});

/** The screen tools over one desktop, held to what `gate` allows; `ctx` is whatever the gate judges a call by. */
export const screenTools = <Ctx>(seat: ScreenSeat, gate: ScreenGate<Ctx>) => ({ ...lookTools(seat, gate), ...elementTools(seat, gate), ...handTools(seat, gate) });
