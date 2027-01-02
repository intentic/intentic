import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { Pixels } from "../png.js";
import { environment } from "../run.js";
import type { SettleOutcome } from "../settle.js";
import { alongPath, type PointerAct, scrollAxis } from "../pointer-acts.js";
import type { MouseButton, Patience, Point, Rect, Size } from "../types.js";
import { type Heard, Helper, HelperAnswerSchema, pictureIn } from "./helper.js";
import { chordPlan, type KeyPlan, modifierKey, typingPlans } from "./key-plan.js";

/* THE HANDS AND EYES A wlroots COMPOSITOR LENDS A PROGRAM (2026-12-31), through one that stays: `ic os hands`, which speaks
   Wayland because this package cannot (a keymap and a picture's memory are handed over as open files, which no socket of
   Node's or Bun's can pass). It holds a keyboard and a pointer of its own, reads the screen already shrunk to the size an
   agent is shown, and hears from the compositor when what is drawn changes. Requests are JSON lines answered in order; a
   picture's bytes follow its answer. Kept for the process's life: starting it is the slow part. */

const SPEAKS = 2;
// A breath between two loads of typed keys, for a program slow to read them.
const BETWEEN_LOADS_MS = 8;

const BUTTON = { left: 0x110, right: 0x111, middle: 0x112 } satisfies Record<MouseButton, number>;

const AnswerSchema = HelperAnswerSchema.extend({
    outcome: z.enum(["settled", "unchanged", "moving"]).optional(),
    taken: z.boolean().optional(),
});
type Answer = z.infer<typeof AnswerSchema>;

/** What the pointer and fingers do, as the helper is told it: in pixels of the whole picture, and by Linux's numbers. */
type HandsAct =
    | readonly ["move", number, number]
    | readonly ["press" | "release" | "drop", number]
    | readonly ["key", number, 0 | 1, number]
    | readonly ["wheel" | "scroll", 0 | 1, number]
    | readonly ["fingers", readonly (readonly [number, number])[]]
    | readonly ["pinch", number, number]
    | readonly ["rest", number];

export class Hands {
    readonly #helper: Helper<Answer>;
    // The layout its keyboard has.
    #keymap = "";
    // One load of keys at a time, whole: a second caller's would land between the first one's.
    #typing: Promise<unknown> = Promise.resolve();

    constructor(command: readonly string[], env: NodeJS.ProcessEnv) {
        this.#helper = new Helper({ command, env, speaks: SPEAKS, answers: AnswerSchema, started: () => void (this.#keymap = "") });
    }

    /** Whether it runs here, starting it where it does not yet: undefined once it does, or why it cannot. */
    async unavailable(): Promise<string | undefined> {
        return await this.#helper.unavailable();
    }

    /** Lets the program go; the next call starts it again. */
    close(): void {
        this.#helper.close();
    }

    async #ask(request: Readonly<Record<string, unknown>>): Promise<Heard<Answer>> {
        return await this.#helper.ask(request);
    }

    #press(plans: readonly KeyPlan[]): Promise<void> {
        const work = async (): Promise<void> => {
            for (const [index, { keymap, strokes }] of plans.entries()) {
                if (index > 0) {
                    await sleep(BETWEEN_LOADS_MS);
                }
                if (this.#keymap !== keymap) {
                    await this.#ask({ do: "keymap", text: keymap });
                    this.#keymap = keymap;
                }
                await this.#ask({ do: "keys", keys: strokes });
            }
        };
        const done = this.#typing.then(work);
        // The next caller waits for this one's end, whichever way it ended; this one's failure is its own caller's.
        this.#typing = done.catch(() => undefined);
        return done;
    }

    async type(text: string): Promise<void> {
        await this.#press(typingPlans(text));
    }

    async key(combo: string): Promise<void> {
        await this.#press([chordPlan(combo)]);
    }

    async #act(size: Size, acts: readonly HandsAct[]): Promise<Heard<Answer>> {
        return await this.#ask({ do: "pointer", size: [size.width, size.height], acts });
    }

    /** False when nothing took what was dragged; undefined when it was taken, or nothing was dragged from one place to another. */
    async point(size: Size, acts: readonly PointerAct[]): Promise<false | undefined> {
        const { answer } = await this.#act(size, wireActs(acts));
        return answer.taken === false ? false : undefined;
    }

    /** A finger down the path, in `ms`. */
    async touch(size: Size, path: readonly Point[], ms: number): Promise<void> {
        await this.#act(size, touchActs(path, ms));
    }

    /** Two fingers on a touchpad over a place, until they are `scale` times as far apart. */
    async pinch(size: Size, at: Point, scale: number): Promise<void> {
        await this.#act(size, [moveTo(at), ["pinch", scale, PINCH_MS]]);
    }

    async look(scale: number, region: Rect, to: { readonly width: number; readonly height: number }): Promise<Pixels> {
        return pictureIn(await this.#ask({ do: "look", scale, region: corners(region), to: [to.width, to.height] }));
    }

    /** Hears what is drawn in `region` from now on. */
    async arm(scale: number, region: Rect): Promise<void> {
        await this.#ask({ do: "arm", scale, region: corners(region) });
    }

    /** What came of it, and the armed region as it was then, at most `to` large. An `ic` from before it sends none. */
    async settled({ noneMs, quietMs, movingMs }: Patience, to?: Size): Promise<{ readonly outcome: SettleOutcome; readonly shown: Pixels | undefined }> {
        const heard = await this.#ask({ do: "settle", quietMs, noneMs, movingMs, ...(to === undefined ? {} : { to: [to.width, to.height] }) });
        return { outcome: heard.answer.outcome ?? "moving", shown: heard.bytes.length === 0 ? undefined : pictureIn(heard) };
    }
}

const corners = ({ x, y, width, height }: Rect): number[] => [x, y, width, height];

const moveTo = ({ x, y }: Point): HandsAct => ["move", Math.round(x), Math.round(y)];

// How far a notch of a wheel scrolls, in the helper's units: what less than one is a part of.
const NOTCH = 15;

// One act as the helper takes it; `mask` is which modifiers are down once it is done.
const wireAct = (act: PointerAct, mask: number): HandsAct => {
    switch (act[0]) {
        case "move":
            return moveTo(act[1]);
        case "press":
        case "release":
        case "drop":
            return [act[0], BUTTON[act[1]]];
        case "key":
            return ["key", modifierKey(act[1]).code, act[2] === "down" ? 1 : 0, mask];
        case "scroll": {
            const { axis, sign } = scrollAxis(act[1]);
            return Number.isInteger(act[2]) ? ["wheel", axis, sign * act[2]] : ["scroll", axis, sign * act[2] * NOTCH];
        }
        case "rest":
            return ["rest", Math.round(act[1])];
    }
};

const wireActs = (acts: readonly PointerAct[]): HandsAct[] => {
    let mask = 0;
    return acts.map((act) => {
        if (act[0] === "key") {
            const { mask: bit } = modifierKey(act[1]);
            mask = act[2] === "down" ? mask | bit : mask & ~bit;
        }
        return wireAct(act, mask);
    });
};

// Two fingers drawn apart take a person about this long.
const PINCH_MS = 300;
// A finger is heard of about this often.
const TOUCH_STEP_MS = 16;

const touchActs = (path: readonly Point[], ms: number): HandsAct[] => {
    const finger = (part: number): HandsAct => {
        const { x, y } = alongPath(path, part);
        return ["fingers", [[Math.round(x), Math.round(y)]]];
    };
    const steps = path.length < 2 ? 1 : Math.max(1, Math.round(ms / TOUCH_STEP_MS));
    return [finger(0), ...Array.from({ length: steps }, (_, step): HandsAct[] => [["rest", Math.round(ms / steps)], finger((step + 1) / steps)]).flat(), ["fingers", []]];
};

interface Session {
    readonly command: readonly string[];
    readonly env: NodeJS.ProcessEnv;
    /** The one that acts and looks. */
    readonly acting: Hands;
    /** Every other one, and those of them no watch has now. */
    readonly watching: Set<Hands>;
    readonly free: Hands[];
}

// Kept per command and session for the process's life: `desktop()` is asked for per tool call.
const running = new Map<string, Session>();

const sessionOf = (command: readonly string[] | undefined): Session | undefined => {
    if (command === undefined) {
        return undefined;
    }
    const env = environment();
    const key = [...command, env["XDG_RUNTIME_DIR"] ?? "", env["WAYLAND_DISPLAY"] ?? ""].join("\u0000");
    let session = running.get(key);
    if (session === undefined) {
        session = { command, env, acting: new Hands(command, env), watching: new Set(), free: [] };
        running.set(key, session);
    }
    return session;
};

/** The helper `command` starts for this session, or undefined where none was named. */
export const handsOf = (command: readonly string[] | undefined): Hands | undefined => sessionOf(command)?.acting;

/** A helper of its own for one watch, until it is given back. One helper hears of one part of the screen, and answers nothing
    else while it is waited on: shared, one agent's wait held another's key press up for two seconds, and the next to arm
    took the first one's place. */
export const watcherOf = (command: readonly string[] | undefined): { readonly hands: Hands; readonly giveBack: () => void } | undefined => {
    const session = sessionOf(command);
    if (session === undefined) {
        return undefined;
    }
    const { watching, free } = session;
    const hands = free.pop() ?? new Hands(session.command, session.env);
    watching.add(hands);
    let lent = true;
    return {
        hands,
        giveBack: () => {
            if (lent && free.length === 0) {
                free.push(hands);
            } else if (lent) {
                // one is kept for the next watch; more are of two agents at once
                watching.delete(hands);
                hands.close();
            }
            lent = false;
        },
    };
};

/** Ends every helper this process started. */
export const closeHands = (): void => {
    for (const { acting, watching } of running.values()) {
        for (const hands of [acting, ...watching]) {
            hands.close();
        }
    }
    running.clear();
};
