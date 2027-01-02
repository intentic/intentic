import type { Modifier } from "./keys.js";
import { DesktopError, type MouseButton, type Point, type Press, type ScrollDirection } from "./types.js";

/* WHAT A MOUSE DOES FOR EACH THING IT IS USED FOR, STEP BY STEP (2027-01-02). Worked out once, for the many ways there are
   to do it: each backend only says how one step goes there. */

export type PointerAct =
    | readonly ["move", Point]
    | readonly ["press" | "release", MouseButton]
    /** Lets go of the button over the place it was last moved to, once what is dragged would be taken there. */
    | readonly ["drop", MouseButton]
    | readonly ["key", Modifier, "down" | "up"]
    /** Notches of a wheel; a fraction of one where the backend can. */
    | readonly ["scroll", ScrollDirection, number]
    | readonly ["rest", number];

export const moveActs = (to: Point): PointerAct[] => [["move", to]];

const holding = (keys: readonly Modifier[] | undefined, acts: readonly PointerAct[]): PointerAct[] => {
    const held = [...new Set(keys ?? [])];
    return [...held.map((key): PointerAct => ["key", key, "down"]), ...acts, ...held.toReversed().map((key): PointerAct => ["key", key, "up"])];
};

const restFor = (ms: number | undefined): PointerAct[] => (ms === undefined || ms <= 0 ? [] : [["rest", ms]]);

/** `gapMs` is what parts one click of several from the next, where a program would take them for one. */
export const clickActs = (at: Point, button: MouseButton, press: Press = {}, gapMs = 0): PointerAct[] => [
    ["move", at],
    ...holding(
        press.holding,
        Array.from({ length: press.times ?? 1 }, (_, turn): PointerAct[] => [
            ...restFor(turn === 0 ? 0 : gapMs),
            ["press", button],
            ...restFor(press.holdMs),
            ["release", button],
        ]).flat(),
    ),
];

export const scrollActs = (at: Point, direction: ScrollDirection, amount: number, keys?: readonly Modifier[]): PointerAct[] => [
    ["move", at],
    ...holding(keys, [["scroll", direction, amount]]),
];

/* How a drag is paced. A toolkit takes a press for a drag once the pointer is some pixels away from where it went down (3 in
   Chromium, 8 in GTK, 10 in Qt), and what is picked up is the thing under that first motion. What is dragged from one place
   to another is carried by the desktop from then on, which a program starts itself, some 50 to 100 ms later: a web page's
   drag that was over before then was never one (0 of 20 in Chromium, 2027-01-02). So it starts with two short moves, and
   ends with `drop`. */
const STARTS_PX: readonly number[] = [6, 12];
const LEG_STEPS = 8;
const STEP_MS = 8;

const between = (from: Point, to: Point, along: number): Point => ({ x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along });

/** The button goes down at the first point, and up at the last after the ones between. */
export const dragActs = (path: readonly Point[], press: Pick<Press, "holding" | "holdMs"> = {}): PointerAct[] => {
    const [from, ...stops] = path;
    const [first] = stops;
    if (from === undefined || first === undefined) {
        throw new DesktopError("A drag needs a place to start and a place to end.");
    }
    const far = Math.hypot(first.x - from.x, first.y - from.y);
    const starts = STARTS_PX.filter((px) => px < far).map((px) => between(from, first, px / far));
    const legs = stops.flatMap((stop, index) => {
        const since = index === 0 ? (starts.at(-1) ?? from) : (stops[index - 1] ?? from);
        return Array.from({ length: LEG_STEPS }, (_, step) => between(since, stop, (step + 1) / LEG_STEPS));
    });
    return [
        ["move", from],
        ...holding(press.holding, [
            ["press", "left"],
            ...[...starts, ...legs].flatMap((to): PointerAct[] => [
                ["rest", STEP_MS],
                ["move", to],
            ]),
            ...restFor(press.holdMs),
            ["drop", "left"],
        ]),
    ];
};

// Where nobody says whether what is dragged would be taken: a program asks the place under it only when the pointer moves, so
// it moves to and fro by a pixel for as long as a drag takes to start and a place to answer.
const NUDGES = 6;
const NUDGE_MS = 30;

/** The same acts for a backend that has no `drop` of its own. */
export const withoutDrop = (acts: readonly PointerAct[]): PointerAct[] => {
    let at: Point | undefined;
    return acts.flatMap((act): PointerAct[] => {
        if (act[0] === "move") {
            at = act[1];
        }
        if (act[0] !== "drop") {
            return [act];
        }
        if (at === undefined) {
            return [["release", act[1]]];
        }
        const over = at;
        const aside = { x: over.x > 0 ? over.x - 1 : over.x + 1, y: over.y };
        return [
            ...Array.from({ length: NUDGES }, (_, turn): PointerAct[] => [
                ["rest", NUDGE_MS],
                ["move", turn % 2 === 0 ? aside : over],
            ]).flat(),
            ["release", act[1]],
        ];
    });
};

/** What undoes the buttons and keys that are still down after `done`, newest first: nobody else could let go of them. */
export const lettingGo = (done: readonly PointerAct[]): PointerAct[] => {
    const down = new Map<string, PointerAct>();
    for (const act of done) {
        if (act[0] === "press") {
            down.set(act[1], ["release", act[1]]);
        } else if (act[0] === "release" || act[0] === "drop") {
            down.delete(act[1]);
        } else if (act[0] === "key") {
            if (act[2] === "down") {
                down.set(act[1], ["key", act[1], "up"]);
            } else {
                down.delete(act[1]);
            }
        }
    }
    return [...down.values()].toReversed();
};

/** Lets go of every button and key these acts touch, wherever among them it stopped. */
export const everythingUp = (acts: readonly PointerAct[]): PointerAct[] =>
    lettingGo(acts.filter((act) => act[0] === "press" || (act[0] === "key" && act[2] === "down")));

/** Whether time passes while a button or a key is down: whoever carries it out may be gone before it is let go of. */
export const restsHolding = (acts: readonly PointerAct[]): boolean =>
    acts.some((act, index) => act[0] === "rest" && lettingGo(acts.slice(0, index)).length > 0);

/** Carries the acts out one after another, and lets go of what is down when one of them fails. */
export const carryOut = async (
    acts: readonly PointerAct[],
    one: (act: Exclude<PointerAct, readonly ["rest", number]>) => Promise<void>,
    rest: (ms: number) => Promise<unknown>,
): Promise<void> => {
    const done: PointerAct[] = [];
    try {
        for (const act of acts) {
            if (act[0] === "rest") {
                await rest(act[1]);
            } else {
                done.push(act);
                await one(act);
            }
        }
    } catch (error) {
        for (const act of lettingGo(done)) {
            if (act[0] !== "rest") {
                // best effort: what failed the act may fail this too, and the act's own failure is the answer
                await one(act).catch(() => undefined);
            }
        }
        throw error;
    }
};

/** Where a path is when `part` of it, 0 to 1, is done: every leg takes as long as another. */
export const alongPath = (path: readonly Point[], part: number): Point => {
    const [first] = path;
    if (first === undefined) {
        throw new DesktopError("A touch needs a place.");
    }
    const legs = path.length - 1;
    const leg = Math.max(0, Math.min(legs - 1, Math.floor(part * legs)));
    return between(path[leg] ?? first, path[leg + 1] ?? path.at(-1) ?? first, legs === 0 ? 0 : part * legs - leg);
};

/** Whole notches, for a wheel that turns no less than one. */
export const notchesOf = (amount: number): number => Math.max(1, Math.round(amount));

/** Which way a scroll goes on its axis: down and right are ahead. */
export const scrollAxis = (direction: ScrollDirection): { readonly axis: 0 | 1; readonly sign: 1 | -1 } => ({
    axis: direction === "up" || direction === "down" ? 0 : 1,
    sign: direction === "up" || direction === "left" ? -1 : 1,
});
