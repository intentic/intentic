import { decodePng, type Desktop, DesktopError, type FrameLog, shoot } from "@intentic/desktop-automation";
import type { screenTools } from "@intentic/desktop-automation/screen-tools";
import { CTRL, type Event, type Screen, type Target } from "./target.js";

/* What an agent does with a pointer, each thing tried many times on a target that says what reached it. A time runs from the
   call to the moment the target heard of it, or to the call's answer; a try that did not do what was asked is a miss,
   with the reason, and its time is not counted. */

type PointerTool = ReturnType<typeof screenTools<undefined>>["pointer"];

interface Place {
    readonly x: number;
    readonly y: number;
}

export interface Bench {
    readonly target: Target;
    readonly screen: Desktop;
    readonly frames: FrameLog;
    readonly tool: PointerTool;
    /** Starts a drag from a process of its own, and answers what ends that process, and what ends only its helper where it
     *  has one. */
    readonly apart: (from: Place, to: Place) => { readonly agent: () => void; readonly helper: () => boolean };
    /** Presses a button of a mouse of the computer's own for a while, as a person does, and answers once it is down. Undefined
     *  where nothing was named that does. */
    readonly person: (() => Promise<{ readonly up: Promise<void> }>) | undefined;
}

/** One try: how long it took in milliseconds, or why it missed. */
export type Try = number | { readonly missed: string };

export interface Scenario {
    readonly name: string;
    readonly about: string;
    /** How many tries count towards the numbers when none are asked for. */
    readonly runs: number;
    readonly once: (bench: Bench) => Promise<Try>;
}

const LATE_MS = 1_500;
const STARTS_MS = 10_000;
const LEFT = 0x110;
const RIGHT = 0x111;
const MIDDLE = 0x112;
const BUTTONS = { left: LEFT, right: RIGHT, middle: MIDDLE } as const;

const between = (low: number, high: number): number => Math.floor(low + Math.random() * (high - low));
const anyOf = <Of>(all: readonly Of[]): Of => all[between(0, all.length)]!;

// A pixel of a screen, off its very edge, where a compositor may hold the pointer back.
const anywhere = ({ screens }: Target, off = 2): Place & { readonly screen: Screen } => {
    const screen = anyOf(screens);
    return { screen, x: between(screen.x + off, screen.x + screen.width - off), y: between(screen.y + off, screen.y + screen.height - off) };
};

// What is pointed at is a pixel, so anywhere within it counts, and a screen that draws several pixels for each of its
// units can be told apart no finer than one unit's.
const within = (event: Event, { x, y }: Place, finest: number): boolean =>
    event.x > x - finest && event.x < x + Math.max(1, finest) && event.y > y - finest && event.y < y + Math.max(1, finest);

const PIXEL = 0.01;
const said = (events: readonly Event[]): string =>
    events.length === 0
        ? "nothing arrived"
        : events
              .map(
                  ({ what, x, y, which, by }) =>
                      `${what}${which === undefined ? "" : ` ${which}`}${by === undefined ? "" : ` by ${by}`} at ${x.toFixed(2)},${y.toFixed(2)}`,
              )
              .join("; ")
              .slice(0, 400);
// What arrived beside the moves, which are many; the moves where there was nothing else.
const missed = (target: Target, wanted: string): Try => {
    const acts = target.events.filter(({ what }) => what !== "move");
    return { missed: `${wanted}: ${said(acts.length > 0 ? acts : target.events)}` };
};

const clickOnce = async ({ target, screen }: Bench, button: keyof typeof BUTTONS): Promise<Try> => {
    const at = anywhere(target);
    target.clear();
    const started = performance.now();
    const done = screen.click(at, button);
    const pressed = await target.until(({ what }) => what === "press", LATE_MS);
    await done;
    await target.caughtUp();
    const released = target.events.find(({ what }) => what === "release");
    const right = pressed !== undefined && within(pressed, at, PIXEL) && pressed.which === BUTTONS[button] && released?.which === BUTTONS[button];
    return right ? pressed.at - started : missed(target, `click ${at.x},${at.y}`);
};

const severalOnce = async ({ target, screen }: Bench, times: number): Promise<Try> => {
    const at = anywhere(target);
    target.clear();
    const started = performance.now();
    await screen.click(at, "left", { times });
    await target.caughtUp();
    const buttons = target.events.filter(({ what }) => what === "press" || what === "release");
    const right =
        buttons.map(({ what }) => what).join(",") === Array.from({ length: times }, () => "press,release").join(",") &&
        buttons.every((event) => within(event, at, PIXEL));
    return right ? (buttons.at(-1)?.at ?? 0) - started : missed(target, `${times} clicks at ${at.x},${at.y}`);
};

const heldOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const at = anywhere(target);
    target.clear();
    const started = performance.now();
    await screen.click(at, "left", { holding: ["ctrl"] });
    await target.caughtUp();
    const pressed = target.events.find(({ what }) => what === "press");
    return pressed !== undefined && within(pressed, at, PIXEL) && pressed.holding === CTRL
        ? pressed.at - started
        : missed(target, `click ${at.x},${at.y} with ctrl`);
};

// Two places on one screen, far enough apart to be a drag.
const twoPlaces = (target: Target, off = 2): readonly [Place, Place] => {
    const from = anywhere(target, off);
    for (;;) {
        const to = {
            x: between(from.screen.x + off, from.screen.x + from.screen.width - off),
            y: between(from.screen.y + off, from.screen.y + from.screen.height - off),
        };
        if (Math.hypot(to.x - from.x, to.y - from.y) >= FAR_ENOUGH) {
            return [from, to];
        }
    }
};
const FAR_ENOUGH = 40;

const dragOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const [from, to] = twoPlaces(target);
    target.clear();
    const started = performance.now();
    await screen.drag([from, to]);
    await target.caughtUp();
    const pressed = target.events.findIndex(({ what }) => what === "press");
    const released = target.events.findIndex(({ what }) => what === "release");
    const start = target.events[pressed];
    const end = target.events[released];
    const moved = target.events.slice(pressed, released).filter(({ what }) => what === "move").length;
    const right = start !== undefined && end !== undefined && within(start, from, PIXEL) && within(end, to, PIXEL) && moved >= 3;
    return right ? end.at - started : missed(target, `drag ${from.x},${from.y} to ${to.x},${to.y}`);
};

// What a browser takes from the first move of a drag until it has made one of it (Chromium, 2027-01-02).
const MAKES_UP_ITS_MIND: readonly [number, number] = [40, 110];

const dropOnce = async ({ target, screen }: Bench): Promise<Try> => {
    if (target.carries === undefined) {
        throw new NotOffered("this target has nothing to pick up");
    }
    const [from, to] = twoPlaces(target);
    target.carries(between(...MAKES_UP_ITS_MIND));
    target.clear();
    try {
        const started = performance.now();
        await screen.drag([from, to]);
        const end = await target.until(({ what }) => what === "dropped" || what === "refused", LATE_MS);
        return end?.what === "dropped" && within(end, to, PIXEL)
            ? end.at - started
            : missed(target, `pick up at ${from.x},${from.y} and drop at ${to.x},${to.y}`);
    } finally {
        target.carries(undefined);
        // A drag that was asked for too late is refused only now.
        await target.until(({ what }) => what === "dropped" || what === "refused", MAKES_UP_ITS_MIND[1]);
        await target.caughtUp();
    }
};

const scrolled = (events: readonly Event[], sideways: boolean): number =>
    events.filter((event) => event.what === "scroll" && event.sideways === sideways).reduce((sum, { by = 0 }) => sum + by, 0);

// One notch, as the compositor itself counts a wheel's.
const NOTCH = 15;

const scrollOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const at = anywhere(target);
    const direction = anyOf(["up", "down", "left", "right"] as const);
    const notches = between(1, 6);
    target.clear();
    const started = performance.now();
    await screen.scroll(at, direction, notches);
    await target.caughtUp();
    const sideways = direction === "left" || direction === "right";
    const way = direction === "up" || direction === "left" ? -1 : 1;
    const events = target.events.filter(({ what }) => what === "scroll");
    const right = scrolled(events, sideways) === way * notches * NOTCH && scrolled(events, !sideways) === 0;
    return right ? (events.at(-1)?.at ?? 0) - started : missed(target, `scroll ${direction} by ${notches}`);
};

// A fifth of a notch, for a map, a timeline or a list that a whole notch overshoots.
const fineOnce = async ({ target, screen }: Bench): Promise<Try> => {
    if (target.wholeNotches) {
        throw new NotOffered("a wheel turns by whole notches here");
    }
    const at = anywhere(target);
    target.clear();
    const started = performance.now();
    await screen.scroll(at, "down", 0.2);
    await target.caughtUp();
    const events = target.events.filter(({ what }) => what === "scroll");
    return Math.abs(scrolled(events, false) - 0.2 * NOTCH) < 0.01
        ? (events.at(-1)?.at ?? 0) - started
        : missed(target, "scroll by a fifth of a notch");
};

// Fingers, where a program has any: the desktop says so itself where it has none.
const fingersOnce = async (
    target: Target,
    touching: () => Promise<void>,
    right: (events: readonly Event[]) => boolean,
    wanted: string,
): Promise<Try> => {
    target.clear();
    const started = performance.now();
    try {
        await touching();
    } catch (error) {
        if (error instanceof DesktopError && error.message.includes("takes no touch")) {
            throw new NotOffered(error.message);
        }
        throw error;
    }
    await target.caughtUp();
    return right(target.events) ? (target.events.at(-1)?.at ?? 0) - started : missed(target, wanted);
};
const only = (events: readonly Event[], kind: Event["what"]): readonly Event[] => events.filter(({ what }) => what === kind);

const tapOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const at = anywhere(target);
    return await fingersOnce(
        target,
        async () => await screen.touch([at], 60),
        (events) =>
            only(events, "finger-down").length === 1 &&
            only(events, "finger-up").length === 1 &&
            events.every((event) => event.what === "move" || within(event, at, PIXEL)),
        `tap ${at.x},${at.y}`,
    );
};

const swipeOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const [from, to] = twoPlaces(target);
    return await fingersOnce(
        target,
        async () => await screen.touch([from, to], 250),
        (events) => {
            const [down] = only(events, "finger-down");
            const up = events.findLast(({ what }) => what === "finger-up");
            return (
                down !== undefined &&
                up !== undefined &&
                within(down, from, PIXEL) &&
                within(up, to, PIXEL) &&
                only(events, "finger-move").length >= 8
            );
        },
        `swipe ${from.x},${from.y} to ${to.x},${to.y}`,
    );
};

const pinchOnce = async ({ target, screen }: Bench): Promise<Try> => {
    const scale = anyOf([0.5, 1.5, 2, 3]);
    const at = anywhere(target);
    return await fingersOnce(
        target,
        async () => await screen.pinch(at, scale),
        (events) => events.at(-1)?.what === "pinch-end" && Math.abs((only(events, "pinch").at(-1)?.by ?? 0) - scale) < 0.02,
        `pinch to ${scale} at ${at.x},${at.y}`,
    );
};

// A control this size is what a toolbar's button or a row's checkbox is.
const SMALL = 16;

// The middle of what is white in a picture of the desktop, as whoever reads it would point at it.
const whiteIn = (png: Buffer): readonly [number, number] | undefined => {
    const { width, height, data } = decodePng(png);
    const box = { left: width, top: height, right: -1, bottom: -1 };
    for (let index = 0; index < width * height; index += 1) {
        // Nearer white than the grey around it: a shrunk edge is a little of both.
        if (data[index * 3]! > 0xb0) {
            const x = index % width;
            const y = Math.floor(index / width);
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
        }
    }
    return box.right < 0 ? undefined : [Math.floor((box.left + box.right) / 2), Math.floor((box.top + box.bottom) / 2)];
};

// Aimed as an agent aims: a small control found in a screenshot, which is shrunk as an agent is shown it, and its middle there.
const aimOnce = async ({ target, screen, frames, tool }: Bench): Promise<Try> => {
    const at = anywhere(target, SMALL * 2);
    target.answers(0);
    const control = await target.control({ screen: at.screen.name, x: at.x, y: at.y }, SMALL);
    try {
        const { png, frame } = await shoot(screen, frames);
        const seen = whiteIn(png);
        if (seen === undefined) {
            return { missed: `a control at ${at.x},${at.y} is not in the picture` };
        }
        target.clear();
        const started = performance.now();
        const done = tool.run({ action: "left_click", coordinate: [seen[0], seen[1]], frame: frame.id }, undefined);
        const pressed = await target.until(({ what }) => what === "press", LATE_MS);
        await done;
        return pressed !== undefined && control.on(pressed)
            ? pressed.at - started
            : missed(target, `a control at ${at.x},${at.y}, seen at ${seen.join(",")}`);
    } finally {
        target.answers(undefined);
        control.gone();
        await target.caughtUp();
    }
};

const textOf = (answer: Readonly<Record<string, unknown>>): string => JSON.stringify(answer["content"]).slice(0, 400);

// What an agent waits for: the whole call, until it answers with what came of the click.
const answeredOnce = async ({ target, screen, frames, tool }: Bench, afterMs: number | undefined): Promise<Try> => {
    // What the click is compared with, and what the agent has just been shown.
    await shoot(screen, frames);
    frames.sent();
    target.answers(afterMs);
    target.clear();
    const started = performance.now();
    const answer = await tool.run({ action: "left_click", coordinate: [between(100, 900), between(100, 300)] }, undefined);
    const took = performance.now() - started;
    target.answers(undefined);
    const shown = textOf(answer).includes("did not change");
    return shown === (afterMs === undefined) ? took : { missed: textOf(answer) };
};

// A form filled in: two fields and the key that sends it. Each of these is one thing an agent knows it will do next.
const FORM = [
    { action: "type", text: "ann" },
    { action: "key", text: "Tab" },
    { action: "type", text: "lee" },
    { action: "key", text: "Return" },
] as const;
const KEYS = FORM.reduce((sum, { action, text }) => sum + (action === "type" ? text.length : 1), 0);

const formOnce = async ({ target, tool }: Bench, together: boolean): Promise<Try> => {
    target.answers(0);
    target.clear();
    const click = { action: "left_click", coordinate: [between(100, 900), between(100, 300)] as [number, number] } as const;
    const started = performance.now();
    if (together) {
        await tool.run({ ...click, next: [...FORM] }, undefined);
    } else {
        await tool.run(click, undefined);
        for (const step of FORM) {
            await tool.run(step, undefined);
        }
    }
    const took = performance.now() - started;
    target.answers(undefined);
    await target.caughtUp();
    const pressed = target.events.filter(({ what }) => what === "press" || what === "key").map(({ what }) => what);
    return pressed[0] === "press" && pressed.length === 1 + KEYS ? took : { missed: `a click and ${KEYS} keys: ${pressed.join(" ")}` };
};

// A person holds a button of their own mouse down. The desktop counts the buttons that are down and tells a program of the first
// alone, so a click meanwhile is one nobody hears of.
const meanwhileOnce = async (bench: Bench): Promise<Try> => {
    const { target, screen, person } = bench;
    if (person === undefined) {
        throw new NotOffered("no --person was named to hold a button");
    }
    const at = anywhere(target);
    const { up } = await person();
    target.clear();
    try {
        const started = performance.now();
        await screen.click(at, "left");
        await target.caughtUp();
        const pressed = target.events.find((event) => event.what === "press" && within(event, at, PIXEL));
        return pressed === undefined ? missed(target, `click ${at.x},${at.y} while a button is held`) : pressed.at - started;
    } finally {
        await up;
    }
};

const handOnce = async (bench: Bench, once: (bench: Bench) => Promise<Try>): Promise<Try> => {
    const hand = bench.target.hand?.(4);
    try {
        return await once(bench);
    } finally {
        hand?.stop();
        await bench.target.caughtUp();
    }
};

// Whoever holds the button is killed in the middle of a drag: how long until the button is up again.
const diesOnce = async ({ target, apart }: Bench, who: "agent" | "helper"): Promise<Try> => {
    const at = anywhere(target);
    target.clear();
    const dragging = apart(at, anywhere(target));
    try {
        if ((await target.until(({ what }) => what === "press", STARTS_MS)) === undefined) {
            return missed(target, "press before the kill");
        }
        const killed = performance.now();
        if (who === "agent") {
            dragging.agent();
        } else if (!dragging.helper()) {
            throw new NotOffered("no program of its own holds the pointer here");
        }
        const released = await target.until(({ what }) => what === "release", LATE_MS);
        return released === undefined ? missed(target, "still held after the kill") : Math.max(0, released.at - killed);
    } finally {
        dragging.agent();
    }
};

/** Thrown by a scenario for what this desktop or this version of the code does not do. */
export class NotOffered extends Error {}

export const SCENARIOS: readonly Scenario[] = [
    {
        name: "move",
        about: "the pointer is where it was sent",
        runs: 500,
        once: async ({ target, screen }) => {
            const at = anywhere(target);
            target.clear();
            const started = performance.now();
            await screen.move(at);
            await target.caughtUp();
            const moved = target.events.findLast(({ what }) => what === "move");
            return moved !== undefined && within(moved, at, PIXEL) ? moved.at - started : missed(target, `move ${at.x},${at.y}`);
        },
    },
    { name: "click", about: "the press has reached the program under it", runs: 500, once: async (bench) => await clickOnce(bench, "left") },
    { name: "right-click", about: "the same with the other button", runs: 200, once: async (bench) => await clickOnce(bench, "right") },
    { name: "middle-click", about: "and the wheel's", runs: 200, once: async (bench) => await clickOnce(bench, "middle") },
    { name: "double-click", about: "both presses, in one place", runs: 300, once: async (bench) => await severalOnce(bench, 2) },
    { name: "triple-click", about: "all three", runs: 200, once: async (bench) => await severalOnce(bench, 3) },
    { name: "ctrl-click", about: "pressed while ctrl was down", runs: 200, once: heldOnce },
    { name: "drag", about: "pressed, moved and let go of in the two places asked for", runs: 200, once: dragOnce },
    {
        name: "drag-and-drop",
        about: "picked up by a program that takes 40 to 110 ms to start a drag, and dropped where asked",
        runs: 200,
        once: dropOnce,
    },
    { name: "scroll", about: "1 to 5 notches, each way", runs: 300, once: scrollOnce },
    { name: "fine-scroll", about: "a fifth of a notch", runs: 200, once: fineOnce },
    { name: "tap", about: "a finger down and up in one place, 60 ms apart", runs: 200, once: tapOnce },
    { name: "swipe", about: "a finger from one place to another in 250 ms", runs: 100, once: swipeOnce },
    { name: "pinch", about: "two fingers apart or together, as far as asked", runs: 100, once: pinchOnce },
    { name: "aim", about: `a control of ${SMALL} pixels, found in a shrunk screenshot of every screen and clicked`, runs: 200, once: aimOnce },
    {
        name: "answer",
        about: "the whole call, for a click the program answers at once",
        runs: 200,
        once: async (bench) => await answeredOnce(bench, 0),
    },
    {
        name: "answer-nothing",
        about: "the whole call, for a click that does nothing",
        runs: 40,
        once: async (bench) => await answeredOnce(bench, undefined),
    },
    {
        name: "form-calls",
        about: "a click, a name, Tab, a name and Return, in five calls one after another",
        runs: 40,
        once: async (bench) => await formOnce(bench, false),
    },
    { name: "form-steps", about: "the same in one call", runs: 40, once: async (bench) => await formOnce(bench, true) },
    { name: "person-holds", about: "a click while a person holds a button of their mouse for half a second", runs: 30, once: meanwhileOnce },
    {
        name: "shared-click",
        about: "a click while a person moves the mouse",
        runs: 300,
        once: async (bench) => await handOnce(bench, async (with_) => await clickOnce(with_, "left")),
    },
    { name: "shared-drag", about: "a drag while a person moves the mouse", runs: 200, once: async (bench) => await handOnce(bench, dragOnce) },
    {
        name: "agent-killed",
        about: "the button is up again after the agent was killed in the middle of a drag",
        runs: 20,
        once: async (bench) => await diesOnce(bench, "agent"),
    },
    {
        name: "helper-killed",
        about: "the same, where only the program that moves the pointer for it was",
        runs: 20,
        once: async (bench) => await diesOnce(bench, "helper"),
    },
];
