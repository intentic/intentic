import { sleep } from "@intentic/base/async";
import type { Modifier } from "./keys.js";
import { type Desktop, DesktopError, type MouseButton, type Point, type Press, type ScrollDirection } from "./types.js";
import type { Pointing } from "./view.js";

/* One mouse or keyboard action as an agent's tool call spells it, carried out on a desktop. Permission-free: a
   person's own machine checks its switches and its safety rules before calling `perform`, the sandbox's virtual
   desktop checks who holds it. Coordinates are read through a Pointing, so they mean pixels of whichever screenshot
   the agent read them off. */

export const INPUT_ACTIONS = [
    "mouse_move",
    "left_click",
    "right_click",
    "middle_click",
    "double_click",
    "triple_click",
    "left_click_drag",
    "tap",
    "swipe",
    "pinch",
    "type",
    "key",
    "scroll",
    "wait",
] as const;
export type InputAction = (typeof INPUT_ACTIONS)[number];

export interface InputCall {
    readonly action: InputAction;
    readonly coordinate?: readonly [number, number] | undefined;
    readonly to?: readonly [number, number] | undefined;
    // The places a drag or a swipe goes through on its way.
    readonly via?: readonly (readonly [number, number])[] | undefined;
    // An element ref, pointed at instead of a coordinate.
    readonly element?: string | undefined;
    // Keys held down during a click, a drag or a scroll.
    readonly holding?: readonly Modifier[] | undefined;
    readonly text?: string | undefined;
    readonly direction?: ScrollDirection | undefined;
    readonly amount?: number | undefined;
    readonly scale?: number | undefined;
    readonly ms?: number | undefined;
    // What a `wait` waits for instead of a time, and the part of the screenshot that counts.
    readonly until?: "change" | "still" | undefined;
    readonly region?: readonly [number, number, number, number] | undefined;
}

// What `wait` waits when given no ms. It was also the fixed beat before every confirming screenshot, until that became
// a wait for the screen itself (settle.ts, 2026-10-20).
const SETTLE_MS = 400;
// A cap on `wait`, so a mis-typed 600000 cannot hold the machine (and the call) for ten minutes.
const MAX_WAIT_MS = 10_000;
// And one on a wait for the screen itself, which is under the minute some agents give any one call.
export const MAX_UNTIL_MS = 45_000;

// A cap on `scroll`, for the same reason: xdotool clicks the wheel once per notch and is stopped after 15 s, so a model's
// 100000000 held the call that long and then failed.
export const MAX_SCROLL_NOTCHES = 50;
// The longest a button or a finger is held for a call: nothing else of the desktop's is done meanwhile.
const MAX_HOLD_MS = 4_000;
// A finger that lifts again, and one that crosses the screen, take about this long.
const TAP_MS = 60;
const SWIPE_MS = 250;
// How far a pinch may go either way in one call; a screen's two fingers spread no further.
const MAX_PINCH = 10;

const point = (value: readonly [number, number] | undefined, name: string): Point => {
    if (value === undefined || value.length !== 2 || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
        throw new DesktopError(`"${name}" must be [x, y] in screenshot pixels, or name an element ref instead.`);
    }
    return { x: value[0], y: value[1] };
};

const CLICK = new Map<InputAction, { readonly button: MouseButton; readonly times: number }>([
    ["left_click", { button: "left", times: 1 }],
    ["right_click", { button: "right", times: 1 }],
    ["middle_click", { button: "middle", times: 1 }],
    ["double_click", { button: "left", times: 2 }],
    ["triple_click", { button: "left", times: 3 }],
]);

const TAKES_KEYS: ReadonlySet<InputAction> = new Set([...CLICK.keys(), "left_click_drag", "scroll"]);

const where = (input: InputCall): string =>
    input.element === undefined || input.element === "" ? `(${input.coordinate?.join(", ") ?? ""})` : `element ${input.element}`;

// What the machine did, in the words the agent reports back to the user. Text is described by length, never
// echoed: it routinely carries whatever the user asked to be typed.
export const describeInput = (input: InputCall): string => {
    const holding = (input.holding?.length ?? 0) > 0 && TAKES_KEYS.has(input.action) ? ` holding ${input.holding?.join("+")}` : "";
    switch (input.action) {
        case "type":
            return `Typed ${input.text?.length ?? 0} characters.`;
        case "key":
            return `Pressed ${input.text ?? ""}.`;
        case "wait":
            return `Waited ${Math.min(input.ms ?? SETTLE_MS, MAX_WAIT_MS)}ms.`;
        case "scroll":
            return `Scrolled ${input.direction ?? "down"} at ${where(input)}${holding}.`;
        case "left_click_drag":
            return `Dragged from ${where(input)} to (${input.to?.join(", ") ?? ""})${holding}.`;
        case "swipe":
            return `Swiped from ${where(input)} to (${input.to?.join(", ") ?? ""}).`;
        case "pinch":
            return `Pinched to ${input.scale ?? ""}× at ${where(input)}.`;
        default:
            return `${input.action.replace(/_/g, " ")} at ${where(input)}${holding}.`;
    }
};

// The text a keyboard action carries, and the sentence that says what a call left out.
export const keyboardText = (action: "type" | "key", text: string | undefined): string => {
    if (text === undefined || text === "") {
        throw new DesktopError(
            action === "type" ? `"text" is required to type.` : `"text" is required to press a key: for example "Return", "ctrl+c", "alt+Tab".`,
        );
    }
    return text;
};

// Where a pointer action starts: the element it names, or its coordinate read through the frame.
const target = async (pointing: Pointing, input: InputCall): Promise<Point> =>
    input.element === undefined || input.element === ""
        ? await pointing.point(point(input.coordinate, "coordinate"))
        : await pointing.element(input.element);

const held = (ms: number | undefined): number | undefined => (ms === undefined ? undefined : Math.min(Math.max(0, ms), MAX_HOLD_MS));

const pressOf = ({ holding, ms }: InputCall): Pick<Press, "holding" | "holdMs"> => ({
    ...(holding === undefined || holding.length === 0 ? {} : { holding }),
    ...(ms === undefined ? {} : { holdMs: held(ms) ?? 0 }),
});

// Everything that is not a keyboard action is pointer work. The drag target is a coordinate only: an element is
// somewhere to start, and "drop it on that element" is a coordinate the agent can read off the same screenshot.
const pointer = async (screen: Desktop, input: InputCall, pointing: Pointing): Promise<string | undefined> => {
    if (input.holding !== undefined && input.holding.length > 0 && !TAKES_KEYS.has(input.action)) {
        throw new DesktopError(`"holding" goes with a click, a drag or a scroll, not with ${input.action}.`);
    }
    const at = await target(pointing, input);
    const path = async (): Promise<Point[]> => {
        const stops = [...(input.via ?? []), ...(input.to === undefined ? [] : [input.to])];
        const ends = point(input.to, "to");
        return [at, ...(await Promise.all(stops.slice(0, -1).map(async (stop) => await pointing.point(point(stop, "via"))))), await pointing.point(ends)];
    };
    const click = CLICK.get(input.action);
    if (click !== undefined) {
        await screen.click(at, click.button, { ...(click.times === 1 ? {} : { times: click.times }), ...pressOf(input) });
        return undefined;
    }
    switch (input.action) {
        case "mouse_move":
            await screen.move(at);
            return undefined;
        case "left_click_drag":
            return (await screen.drag(await path(), pressOf(input))) === false
                ? "Nothing there took what was dragged: it was let go of over a place that does not accept it, or not yet."
                : undefined;
        case "scroll":
            await screen.scroll(at, input.direction ?? "down", Math.min(Math.abs(input.amount ?? 3), MAX_SCROLL_NOTCHES), input.holding);
            return undefined;
        case "tap":
            await screen.touch([at], held(input.ms) ?? TAP_MS);
            return undefined;
        case "swipe":
            await screen.touch(await path(), held(input.ms) ?? SWIPE_MS);
            return undefined;
        case "pinch": {
            const { scale } = input;
            if (scale === undefined || !(scale >= 1 / MAX_PINCH && scale <= MAX_PINCH)) {
                throw new DesktopError(`"scale" says how far a pinch goes: 2 for twice as large, 0.5 for half, from ${1 / MAX_PINCH} to ${MAX_PINCH}.`);
            }
            await screen.pinch(at, scale);
            return undefined;
        }
        default:
            throw new DesktopError(`"${input.action}" is not something this desktop can do.`);
    }
};

// Carries one action out. `wait` is bounded; everything else reaches the desktop. Answers what the agent must be told
// besides describeInput's sentence: the desktop's caveat on a typed text, where it could not vouch for all of it, and that
// nothing took what was dragged.
export const perform = async (screen: Desktop, input: InputCall, pointing: Pointing): Promise<string | undefined> => {
    if (input.action === "wait") {
        await sleep(Math.min(Math.max(0, input.ms ?? SETTLE_MS), MAX_WAIT_MS));
        return undefined;
    }
    if (input.action === "type") {
        return await screen.type(keyboardText("type", input.text));
    }
    if (input.action === "key") {
        return void (await screen.key(keyboardText("key", input.text)));
    }
    return await pointer(screen, input, pointing);
};
