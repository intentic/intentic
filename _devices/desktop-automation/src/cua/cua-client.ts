import { type ChildProcess, spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { jsonLines } from "@intentic/base/json-lines";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { CUA_DRIVER_VERSION } from "./cua-pin.js";
import { environment } from "../run.js";
import { DesktopError } from "../types.js";

/* The stdio half of cua.ts: one cua-driver process and one MCP session on it, and the shapes every tool answers in. */

export const CALL_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 10_000;
const PROTOCOL_VERSION = "2025-06-18";
// One short label for every call: the driver keys its sessions by it, and a client is one session.
const SESSION = "intentic";
// Where `mcp` owns the runtime (Linux, Windows) it draws an agent cursor of its own on the screen: measured on the
// sandbox desktop under 0.69.0, a full-screen override-redirect window ("Cua.AgentCursorOverlay.default") with an orange
// arrow where it last acted, which every capture of the display but the driver's own showed, the owner's view and this
// package's screenshots included. Off there. On macOS `mcp` only proxies to the app's daemon, whose overlay the
// driver's own captures (the only ones there) leave out.
const OVERLAY_OFF = process.platform === "darwin" ? [] : ["--no-overlay"];

export const CUA_INSTALL =
    process.platform === "win32"
        ? "Windows reads a window's controls through UI Automation of its own; cua-driver is only used there when INTENTIC_DESKTOP_DRIVER=cua names it."
        : `Install the cua-driver Intentic pins (${CUA_DRIVER_VERSION}): on an Intentic device run \`intentic-machine cua-driver install\`; the sandbox image carries it.`;

// One MCP tool result. `structuredContent` is read by whichever tool asked, against that tool's own schema.
const ToolResultSchema = z.object({
    content: z
        .array(z.object({ type: z.string().catch(""), text: z.string().optional().catch(undefined), data: z.string().optional().catch(undefined) }))
        .catch([]),
    structuredContent: z.unknown().optional(),
    isError: z.boolean().catch(false),
});

export type ToolResult = z.infer<typeof ToolResultSchema>;

// What a refusal says about itself (0.69's error results): a code, and the delivery mode that would get through.
const RefusalSchema = z
    .object({
        code: z.string().optional().catch(undefined),
        refusal: z.object({ code: z.string().optional().catch(undefined) }).optional().catch(undefined),
        escalation: z.object({ recommended: z.string().optional().catch(undefined) }).optional().catch(undefined),
    })
    .catch({});

export interface Refusal {
    readonly code: string | undefined;
    readonly escalation: string | undefined;
}

const refusalOf = (result: ToolResult): Refusal => {
    const said = RefusalSchema.parse(result.structuredContent ?? {});
    return { code: said.code ?? said.refusal?.code, escalation: said.escalation?.recommended };
};

// A tool result the driver marked as an error, in its own words, with what it said of itself kept for the caller that
// can do something about it (elementAct escalating to the foreground, a stale token said plainly).
export class CuaToolError extends DesktopError {
    readonly code: string | undefined;
    readonly escalation: string | undefined;
    constructor(message: string, refusal: Refusal) {
        super(message);
        this.name = "CuaToolError";
        this.code = refusal.code;
        this.escalation = refusal.escalation;
    }
}

// One line the driver wrote: an answer to a request (by id), or something this client does not wait on.
const AnswerSchema = z.object({
    id: z.number(),
    result: z.unknown().optional(),
    error: z.object({ message: z.string().catch("no reason given") }).optional().catch(undefined),
});

type Answer = z.infer<typeof AnswerSchema>;

interface Pending {
    readonly resolve: (message: Answer) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

// A JSON value the driver may send as a tool argument or a request's params.
type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json | undefined };
export type ToolArgs = { readonly [key: string]: Json | undefined };
type RequestParams = { readonly [key: string]: Json | undefined };

// A line of the driver's output as an answer this client waits on, or undefined for anything else (a notification,
// a log line on the wrong stream, a partial write).
const answerIn = (line: string): Answer | undefined => parseJsonWith(line, AnswerSchema);

const textOf = (result: ToolResult): string =>
    result.content
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("\n")
        .trim();

// The driver's refusals run to a paragraph of advice for its own agents ("Next: …"); the first is what happened.
const firstParagraph = (text: string): string => text.split(/\n\s*(?:Next:|\n)/)[0]?.trim() ?? "";

/* One driver process and one MCP session on it, started on the first call and started again after it exits. Requests
   are newline-delimited JSON-RPC, as MCP's stdio transport is. On Linux and Windows `cua-driver mcp` owns the runtime
   in its own process; on macOS it is a proxy to the daemon it launches from /Applications/CuaDriver.app, which is
   what Accessibility and Screen Recording are granted to. */
export class CuaClient {
    readonly #binary: string;
    readonly #env: NodeJS.ProcessEnv;
    #child: ChildProcess | undefined;
    #ready: Promise<void> | undefined;
    #next = 0;
    readonly #pending = new Map<number, Pending>();

    constructor(binary: string, env: NodeJS.ProcessEnv = environment()) {
        this.#binary = binary;
        // The driver's own telemetry and self-update checks stay off: this process is not its user.
        this.#env = { ...env, CUA_DRIVER_RS_TELEMETRY_ENABLED: "false", CUA_DRIVER_RS_UPDATE_CHECK: "false" };
    }

    #fail(error: Error): void {
        for (const [, pending] of this.#pending) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.#pending.clear();
        this.#child = undefined;
        this.#ready = undefined;
    }

    // One reader per driver process, so a line a dead driver left half-written never prefixes the next one's first.
    #read(stdout: Readable): void {
        void (async () => {
            for await (const line of jsonLines(stdout)) {
                const message = answerIn(line);
                const pending = message === undefined ? undefined : this.#pending.get(message.id);
                if (message !== undefined && pending !== undefined) {
                    clearTimeout(pending.timer);
                    this.#pending.delete(message.id);
                    pending.resolve(message);
                }
            }
            // allow(silent-catch): a stdout torn down with the driver ends the reading; its exit fails what was pending.
        })().catch(() => undefined);
    }

    #request(method: string, params: RequestParams, timeoutMs: number): Promise<Answer> {
        const child = this.#child;
        if (child?.stdin === null || child?.stdin === undefined) {
            return Promise.reject(new DesktopError("cua-driver is not running."));
        }
        this.#next += 1;
        const id = this.#next;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new DesktopError(`cua-driver did not answer ${method} within ${timeoutMs / 1_000}s.`));
            }, timeoutMs);
            this.#pending.set(id, { resolve, reject, timer });
            child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
    }

    #start(): Promise<void> {
        const child = spawn(this.#binary, ["mcp", ...OVERLAY_OFF], { env: this.#env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
        this.#child = child;
        if (child.stdout !== null) {
            this.#read(child.stdout);
        }
        child.on("error", (error: NodeJS.ErrnoException) =>
            this.#fail(new DesktopError(error.code === "ENOENT" ? `There is no cua-driver at ${this.#binary}.` : `cua-driver failed: ${error.message}`, CUA_INSTALL)),
        );
        child.on("exit", (code) => this.#fail(new DesktopError(`cua-driver exited (${code ?? "signal"}).`)));
        return (async () => {
            await this.#request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "intentic", version: "1" } }, START_TIMEOUT_MS);
            child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
            // Optional since 0.6x, kept: it names the session every later call repeats.
            await this.#call("start_session", {}, START_TIMEOUT_MS);
        })();
    }

    async #call(name: string, args: ToolArgs, timeoutMs: number): Promise<ToolResult> {
        const answer = await this.#request("tools/call", { name, arguments: { ...args, session: SESSION } }, timeoutMs);
        if (answer.error !== undefined) {
            throw new DesktopError(`cua-driver refused ${name}: ${answer.error.message}`);
        }
        const result = ToolResultSchema.safeParse(answer.result ?? {});
        if (!result.success) {
            throw new DesktopError(`cua-driver answered ${name} with something that is not a tool result.`);
        }
        return result.data;
    }

    // One tool call; a result the driver marks as an error is thrown in its own words, as a CuaToolError.
    async call(name: string, args: ToolArgs = {}, timeoutMs: number = CALL_TIMEOUT_MS): Promise<ToolResult> {
        this.#ready ??= this.#start().catch((error) => {
            this.#child?.kill();
            this.#fail(error instanceof Error ? error : new Error(String(error)));
            throw error;
        });
        await this.#ready;
        const result = await this.#call(name, args, timeoutMs);
        if (result.isError) {
            throw new CuaToolError(`cua-driver ${name}: ${firstParagraph(textOf(result)) || "failed"}`, refusalOf(result));
        }
        return result;
    }

    stop(): void {
        this.#child?.kill();
        this.#fail(new DesktopError("cua-driver was stopped."));
    }
}

export const imageOf = (result: ToolResult): Buffer => {
    const image = result.content.find((part) => part.type === "image" && part.data !== undefined);
    if (image?.data === undefined) {
        throw new DesktopError("cua-driver answered the screenshot without an image.");
    }
    return Buffer.from(image.data, "base64");
};

// A coordinate or size the driver reported; anything else reads as zero, a place nobody can point at.
export const length = z.number().refine(Number.isFinite).catch(0);

// What one tool's structuredContent holds, read with the schema for that tool; a shape the driver changed reads as
// its empty form rather than as a crash.
export const structured = <Schema extends z.ZodType>(result: ToolResult, schema: Schema): z.output<Schema> => schema.parse(result.structuredContent ?? {});
