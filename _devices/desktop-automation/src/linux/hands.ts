import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import type { Pixels } from "../png.js";
import { environment } from "../run.js";
import type { SettleOutcome } from "../settle.js";
import { DesktopError, type MouseButton, type Point, type Rect, type ScrollDirection } from "../types.js";
import { chordPlan, type KeyPlan, typingPlans } from "./key-plan.js";

/* THE HANDS AND EYES A wlroots COMPOSITOR LENDS A PROGRAM (2026-12-31), through one that stays: `ic os hands`, which speaks
   Wayland because this package cannot (a keymap and a picture's memory are handed over as open files, which no socket of
   Node's or Bun's can pass). It holds a keyboard and a pointer of its own, reads the screen already shrunk to the size an
   agent is shown, and hears from the compositor when what is drawn changes. Requests are JSON lines answered in order; a
   picture's bytes follow its answer. Kept for the process's life: starting it is the slow part. */

const SPEAKS = 1;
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

/** What the pointer does, in pixels of the picture `size` is the size of. */
export type PointerAct = readonly ["move", number, number] | readonly ["press" | "release", number] | readonly ["wheel", 0 | 1, number] | readonly ["rest", number];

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

    async pointer(size: { readonly width: number; readonly height: number }, acts: readonly PointerAct[]): Promise<void> {
        await this.#ask({ do: "pointer", size: [size.width, size.height], acts });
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

const at = ({ x, y }: Point): PointerAct => ["move", Math.round(x), Math.round(y)];

// How a drag is paced: a toolkit starts one only once it sees motion with the button down.
const DRAG_STEPS = 8;
const DRAG_STEP_MS = 8;

/** What the pointer does for each thing a mouse is used for. */
export const pointerActs = {
    move: (to: Point): PointerAct[] => [at(to)],
    click: (to: Point, button: MouseButton, times: number): PointerAct[] => [
        at(to),
        ...Array.from({ length: times }, (): PointerAct[] => [["press", BUTTON[button]], ["release", BUTTON[button]]]).flat(),
    ],
    drag: (from: Point, to: Point): PointerAct[] => [
        at(from),
        ["press", BUTTON.left],
        ...Array.from({ length: DRAG_STEPS }, (_, step): PointerAct[] => {
            const along = (step + 1) / DRAG_STEPS;
            return [["rest", DRAG_STEP_MS], at({ x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along })];
        }).flat(),
        ["release", BUTTON.left],
    ],
    scroll: (to: Point, direction: ScrollDirection, notches: number): PointerAct[] => [
        at(to),
        ["wheel", direction === "up" || direction === "down" ? 0 : 1, direction === "up" || direction === "left" ? -notches : notches],
    ],
} as const;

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
