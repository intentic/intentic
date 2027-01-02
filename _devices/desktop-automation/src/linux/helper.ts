import { type ChildProcess, spawn } from "node:child_process";
import { setPriority } from "node:os";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import type { Pixels } from "../png.js";
import { DesktopError } from "../types.js";

/* A PROGRAM OF `ic os` THAT STAYS AND IS ASKED THINGS (hands.ts, history/keeper.ts): it says it is ready, then answers
   requests, each a line of JSON, in the order they came and with their number; bytes an answer announces follow it. */

const STARTS_WITHIN_MS = 5_000;
const ANSWERS_WITHIN_MS = 10_000;
// An `ic` from before the program refuses it, and is replaced by a newer one behind this process's back.
const ASK_AGAIN_MS = 30_000;

const ReadySchema = z.object({ ready: z.literal(true), speaks: z.number() });

/** What every answer has; a program's own schema adds what it says. */
export const HelperAnswerSchema = z.object({
    id: z.number(),
    error: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    bytes: z.number().int().nonnegative().optional(),
});
type HelperAnswer = z.infer<typeof HelperAnswerSchema>;

export interface Heard<Answer> {
    readonly answer: Answer;
    readonly bytes: Uint8Array;
}

interface Pending<Answer> {
    readonly resolve: (heard: Heard<Answer>) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

export interface HelperProgram<Answer> {
    readonly command: readonly string[];
    readonly env: NodeJS.ProcessEnv;
    /** The least version of its lines this asks for. */
    readonly speaks: number;
    readonly answers: z.ZodType<Answer>;
    /** Nobody waits for it: everything else on the machine goes first. */
    readonly goesLast?: boolean;
    /** A new one was started: what was said to the last is unknown to it. */
    readonly started?: () => void;
}

// The answers in a stream of lines and pictures, one at a time.
class Listening<Answer extends HelperAnswer> {
    #held: Buffer = Buffer.alloc(0);
    // Pre-allocated target for an incoming picture: copies each pipe chunk directly in with zero Buffer.concat pass.
    #picture: Uint8Array | undefined;
    #filled = 0;
    #missing = 0;
    #answer: Answer | undefined;
    readonly #line: (line: string) => Answer | undefined;
    readonly #heard: (heard: Heard<Answer>) => void;

    constructor(line: (line: string) => Answer | undefined, heard: (heard: Heard<Answer>) => void) {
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

const goLast = (pid: number): void => {
    try {
        setPriority(pid, 10);
    } catch {
        // ended already, which its exit says
    }
};

export class Helper<Answer extends HelperAnswer> {
    readonly #program: HelperProgram<Answer>;
    #child: ChildProcess | undefined;
    #started: Promise<void> | undefined;
    #refused: { readonly why: string; readonly at: number } | undefined;
    #next = 0;
    readonly #pending = new Map<number, Pending<Answer>>();

    constructor(program: HelperProgram<Answer>) {
        this.#program = program;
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
        const [program = "", ...args] = this.#program.command;
        const child = spawn(program, args, { env: this.#program.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        this.#child = child;
        this.#program.started?.();
        if (this.#program.goesLast === true && child.pid !== undefined) {
            goLast(child.pid);
        }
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
                over(`"${this.#program.command.join(" ")}" was not ready within ${STARTS_WITHIN_MS / 1_000}s.`);
                child.kill();
            }, STARTS_WITHIN_MS);
            const listening = new Listening<Answer>(
                (line) => {
                    const ready = parseJsonWith(line, ReadySchema);
                    if (ready === undefined) {
                        return parseJsonWith(line, this.#program.answers);
                    }
                    if (ready.speaks < this.#program.speaks) {
                        over(`"${this.#program.command.join(" ")}" is from before what this asks of it.`);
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
            child.on("exit", (code, signal) => over(said.trim() === "" ? `"${this.#program.command.join(" ")}" ended (${code ?? signal ?? "no reason"}).` : said.trim()));
        });
    }

    #failAll(error: Error): void {
        for (const pending of this.#pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.#pending.clear();
    }

    #settle(heard: Heard<Answer>): void {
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

    async ask(request: Readonly<Record<string, unknown>>): Promise<Heard<Answer>> {
        const why = await this.unavailable();
        const child = this.#child;
        if (why !== undefined || child?.stdin === null || child?.stdin === undefined) {
            throw new DesktopError(why ?? "The screen's helper is not running.");
        }
        const { stdin } = child;
        this.#next += 1;
        const id = this.#next;
        return await new Promise<Heard<Answer>>((resolve, reject) => {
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
}

/** The picture that came with an answer. */
export const pictureIn = ({ answer: { width = 0, height = 0 }, bytes }: Heard<HelperAnswer>): Pixels => {
    if (width <= 0 || height <= 0 || bytes.length !== width * height * 3) {
        throw new DesktopError(`The screen's helper answered a picture of ${width}×${height} in ${bytes.length} bytes.`);
    }
    return { width, height, data: bytes };
};
