import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import type { Pixels } from "../png.js";
import { environment } from "../run.js";
import type { SettleOutcome } from "../settle.js";
import { DesktopError, type MouseButton, type Point, type Rect, type Size } from "../types.js";
import { alongPath, type PointerAct, scrollAxis } from "../pointer-acts.js";
import { chordPlan, type KeyPlan, modifierKey, typingPlans } from "./key-plan.js";

/* THE HANDS AND EYES A wlroots COMPOSITOR LENDS A PROGRAM (2026-12-31), through one that stays: `ic os hands`, which speaks
   Wayland because this package cannot (a keymap and a picture's memory are handed over as open files, which no socket of
   Node's or Bun's can pass). It holds a keyboard and a pointer of its own, reads the screen already shrunk to the size an
   agent is shown, and hears from the compositor when what is drawn changes. Requests are JSON lines answered in order; a
   picture's bytes follow its answer. Kept for the process's life: starting it is the slow part. */

const SPEAKS = 2;
const STARTS_WITHIN_MS = 5_000;
const ANSWERS_WITHIN_MS = 10_000;
// An `ic` from before the helper refuses it, and is replaced by a newer one behind this process's back.
const ASK_AGAIN_MS = 30_000;
// A breath between two loads of typed keys, for a program slow to read them.
const BETWEEN_LOADS_MS = 8;

const BUTTON = { left: 0x110, right: 0x111, middle: 0x112 } satisfies Record<MouseButton, number>;

const ReadySchema = z.object({ ready: z.literal(true), speaks: z.number() });
const AnswerSchema = z.object({
    id: z.number(),
    error: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    bytes: z.number().int().nonnegative().optional(),
    outcome: z.enum(["settled", "unchanged", "moving"]).optional(),
    taken: z.boolean().optional(),
});
type Answer = z.infer<typeof AnswerSchema>;

interface Heard {
    readonly answer: Answer;
    readonly bytes: Uint8Array;
}

interface Pending {
    readonly resolve: (heard: Heard) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

/** What the pointer and fingers do, as the helper is told it: in pixels of the whole picture, and by Linux's numbers. */
type HandsAct =
    | readonly ["move", number, number]
    | readonly ["press" | "release" | "drop", number]
    | readonly ["key", number, 0 | 1, number]
    | readonly ["wheel" | "scroll", 0 | 1, number]
    | readonly ["fingers", readonly (readonly [number, number])[]]
    | readonly ["pinch", number, number]
    | readonly ["rest", number];

interface Quiet {
    /** How long nothing may be drawn before the screen counts as still. */
    readonly quietMs: number;
    /** How long the first change is waited for, and how long one that never ends is. */
    readonly noneMs: number;
    readonly movingMs: number;
}

// The answers in a stream of lines and pictures, one at a time.
class Listening {
    #held: Buffer = Buffer.alloc(0);
    // Pre-allocated target for an incoming picture: copies each pipe chunk directly in with zero Buffer.concat pass.
    #picture: Uint8Array | undefined;
    #filled = 0;
    #missing = 0;
    #answer: Answer | undefined;
    readonly #line: (line: string) => Answer | undefined;
    readonly #heard: (heard: Heard) => void;

    constructor(line: (line: string) => Answer | undefined, heard: (heard: Heard) => void) {
        this.#line = line;
        this.#heard = heard;
    }

    take(chunk: Buffer): void {
        let rest = chunk;
        while (rest.length > 0) {
            rest = this.#answer === undefined ? this.#takeLine(rest) : this.#takePicture(this.#answer, rest);
        }
    }

    #takeLine(chunk: Buffer): Buffer {
        const end = chunk.indexOf(0x0a);
        if (end === -1) {
            this.#held = this.#held.length === 0 ? chunk : Buffer.concat([this.#held, chunk]);
            return Buffer.alloc(0);
        }
        const line = this.#held.length === 0 ? chunk.toString("utf8", 0, end) : Buffer.concat([this.#held, chunk.subarray(0, end)]).toString("utf8");
        this.#held = Buffer.alloc(0);
        const answer = this.#line(line);
        if (answer !== undefined && (answer.bytes ?? 0) > 0) {
            const total = answer.bytes ?? 0;
            this.#answer = answer;
            this.#missing = total;
            this.#filled = 0;
            this.#picture = new Uint8Array(total);
        } else if (answer !== undefined) {
            this.#heard({ answer, bytes: new Uint8Array(0) });
        }
        return chunk.subarray(end + 1);
    }

    #takePicture(answer: Answer, chunk: Buffer): Buffer {
        const take = Math.min(chunk.length, this.#missing);
        const target = this.#picture;
        if (target !== undefined) {
            target.set(take === chunk.length ? chunk : chunk.subarray(0, take), this.#filled);
        }
        this.#filled += take;
        this.#missing -= take;
        if (this.#missing === 0) {
            const bytes = target ?? new Uint8Array(0);
            this.#answer = undefined;
            this.#picture = undefined;
            this.#filled = 0;
            this.#heard({ answer, bytes });
        }
        return chunk.subarray(take);
    }
}

export class Hands {
    readonly #command: readonly string[];
    readonly #env: NodeJS.ProcessEnv;
    #child: ChildProcess | undefined;
    #started: Promise<void> | undefined;
    #refused: { readonly why: string; readonly at: number } | undefined;
    #next = 0;
    // The layout its keyboard has.
    #keymap = "";
    // One load of keys at a time, whole: a second caller's would land between the first one's.
    #typing: Promise<unknown> = Promise.resolve();
    readonly #pending = new Map<number, Pending>();

    constructor(command: readonly string[], env: NodeJS.ProcessEnv) {
        this.#command = command;
        this.#env = env;
    }

    /** Whether it runs here, starting it where it does not yet: undefined once it does, or why it cannot. */
    async unavailable(): Promise<string | undefined> {
        if (this.#refused !== undefined && Date.now() - this.#refused.at < ASK_AGAIN_MS) {
            return this.#refused.why;
        }
        try {
            await (this.#started ??= this.#start());
            this.#refused = undefined;
            return undefined;
        } catch (error) {
            const why = errorMessage(error);
            this.#refused = { why, at: Date.now() };
            return why;
        }
    }

    /** Lets the program go; the next call starts it again. */
    close(): void {
        this.#child?.kill();
    }

    #start(): Promise<void> {
        const [program = "", ...args] = this.#command;
        const child = spawn(program, args, { env: this.#env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        this.#child = child;
        this.#keymap = "";
        // It never keeps the process that asked alive.
        child.unref();
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
            // SAFETY: a child's pipes are sockets in Node and Bun alike; one that is not has nothing to let go of.
            (stream as unknown as { unref?: () => void } | null)?.unref?.();
        }
        let said = "";
        child.stderr.on("data", (chunk: Buffer) => {
            said = `${said}${chunk.toString()}`.slice(-500);
        });
        // A program that ended before it read a request answers EPIPE here; its exit says why.
        child.stdin.on("error", () => undefined);
        return new Promise((resolve, reject) => {
            const over = (why: string): void => {
                clearTimeout(timer);
                const error = new DesktopError(why);
                reject(error);
                if (this.#child === child) {
                    this.#child = undefined;
                    this.#started = undefined;
                    this.#failAll(error);
                }
            };
            const timer = setTimeout(() => {
                over(`"${this.#command.join(" ")}" was not ready within ${STARTS_WITHIN_MS / 1_000}s.`);
                child.kill();
            }, STARTS_WITHIN_MS);
            const listening = new Listening(
                (line) => {
                    const ready = parseJsonWith(line, ReadySchema);
                    if (ready === undefined) {
                        return parseJsonWith(line, AnswerSchema);
                    }
                    if (ready.speaks < SPEAKS) {
                        over(`"${this.#command.join(" ")}" is from before what this asks of it.`);
                        child.kill();
                    } else {
                        clearTimeout(timer);
                        resolve();
                    }
                    return undefined;
                },
                (heard) => this.#settle(heard),
            );
            child.stdout.on("data", (chunk: Buffer) => listening.take(chunk));
            child.on("error", (error) => over(`"${program}" could not be started: ${error.message}`));
            child.on("exit", (code, signal) => over(said.trim() === "" ? `"${this.#command.join(" ")}" ended (${code ?? signal ?? "no reason"}).` : said.trim()));
        });
    }

    #failAll(error: Error): void {
        for (const pending of this.#pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.#pending.clear();
    }

    #settle(heard: Heard): void {
        const pending = this.#pending.get(heard.answer.id);
        if (pending === undefined) {
            return;
        }
        this.#pending.delete(heard.answer.id);
        clearTimeout(pending.timer);
        if (heard.answer.error === undefined) {
            pending.resolve(heard);
        } else {
            pending.reject(new DesktopError(heard.answer.error));
        }
    }

    async #ask(request: Readonly<Record<string, unknown>>): Promise<Heard> {
        const why = await this.unavailable();
        const child = this.#child;
        if (why !== undefined || child?.stdin === null || child?.stdin === undefined) {
            throw new DesktopError(why ?? "The screen's helper is not running.");
        }
        const { stdin } = child;
        this.#next += 1;
        const id = this.#next;
        return await new Promise<Heard>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new DesktopError(`The screen's helper did not answer "${String(request["do"])}" within ${ANSWERS_WITHIN_MS / 1_000}s, so it was stopped.`));
                // Its answers come in order, so nothing asked after this one is answered either.
                child.kill();
            }, ANSWERS_WITHIN_MS);
            this.#pending.set(id, { resolve, reject, timer });
            stdin.write(`${JSON.stringify({ id, ...request })}\n`);
        });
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

    async #act(size: Size, acts: readonly HandsAct[]): Promise<Heard> {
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
        const { answer, bytes } = await this.#ask({ do: "look", scale, region: corners(region), to: [to.width, to.height] });
        const { width = 0, height = 0 } = answer;
        if (width <= 0 || height <= 0 || bytes.length !== width * height * 3) {
            throw new DesktopError(`The screen's helper answered a picture of ${width}×${height} in ${bytes.length} bytes.`);
        }
        return { width, height, data: bytes };
    }

    /** Hears what is drawn in `region` from now on. */
    async arm(scale: number, region: Rect): Promise<void> {
        await this.#ask({ do: "arm", scale, region: corners(region) });
    }

    async settled(quiet: Quiet): Promise<SettleOutcome> {
        const { answer } = await this.#ask({ do: "settle", ...quiet });
        return answer.outcome ?? "moving";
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

// One helper per command and session, for the process's life: `desktop()` is asked for per tool call.
const running = new Map<string, Hands>();

/** The helper `command` starts for this session, or undefined where none was named. */
export const handsOf = (command: readonly string[] | undefined): Hands | undefined => {
    if (command === undefined) {
        return undefined;
    }
    const env = environment();
    const key = [...command, env["XDG_RUNTIME_DIR"] ?? "", env["WAYLAND_DISPLAY"] ?? ""].join("\u0000");
    let hands = running.get(key);
    if (hands === undefined) {
        hands = new Hands(command, env);
        running.set(key, hands);
    }
    return hands;
};

/** Ends every helper this process started. */
export const closeHands = (): void => {
    for (const hands of running.values()) {
        hands.close();
    }
    running.clear();
};
