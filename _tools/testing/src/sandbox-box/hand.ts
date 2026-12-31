import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { labelOf } from "./docker.js";

// Reaches into a running sandbox from beside it: a second container of the same image that joins its network and process
// namespaces and none of its limits, so it still asks, signals and measures when the sandbox can no longer start a
// process. It ends with the sandbox it was joined to.

export interface Answer {
    /** When it was asked, on the hand's clock. */
    readonly at: number;
    readonly ms: number;
    /** 0 when nothing answered in time. */
    readonly status: number;
    readonly body: string;
}

export interface Sample {
    readonly at: number;
    readonly ms: number;
    readonly status: number;
    readonly why?: string;
}

export interface Ask {
    readonly method?: "GET" | "POST" | "DELETE";
    /** A route of the daemon's. */
    readonly path?: string;
    /** Or any address inside the sandbox. */
    readonly url?: string;
    readonly body?: unknown;
    readonly timeoutMs?: number;
}

export interface RunningProcess {
    readonly pid: number;
    readonly ppid: number;
    /** The kernel's start tick: with the pid, one process and no other. */
    readonly startedAt: number;
    readonly name: string;
    readonly args: string;
    readonly cpuMs: number;
    /** `oom_score_adj`: how much sooner than the daemon the kernel ends it for memory. */
    readonly rank: number;
}

export interface Health {
    readonly boot?: {
        readonly ready?: boolean;
        readonly startedAt?: number;
        readonly steps?: readonly { readonly key: string; readonly state: string }[];
        readonly areas?: Readonly<Record<string, string>>;
    };
    readonly build?: { readonly version?: string };
}

export type Ready =
    { readonly ready: true; readonly at: number; readonly health: Health } | { readonly ready: false; readonly at: number; readonly last: string };

export interface Flood {
    readonly path: string;
    readonly body: unknown;
    readonly count: number;
    readonly parallel: number;
    readonly forMs: number;
}

export interface Flooded {
    readonly sent: number;
    readonly refused: number;
    readonly ms: number;
    readonly why?: string;
}

const PROGRAM = readFileSync(join(import.meta.dirname, "hand-program.mjs"), "utf8");
// Its own copy of node: the image's file would be mapped by this process too, and shared pages are what memory is about.
const START = 'cp "$(command -v node)" /tmp/hand && exec /tmp/hand --input-type=module -e "$0"';
const START_MS = 60_000;
// Past what an operation was itself given, before the hand is taken for gone.
const GRACE_MS = 30_000;

interface Pending {
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
}

export class Hand {
    private readonly pending = new Map<number, Pending>();
    private next = 1;
    private ended: Error | undefined;

    private constructor(private readonly child: ChildProcessWithoutNullStreams) {
        let said = "";
        child.stderr.on("data", (chunk: Buffer) => {
            said = `${said}${chunk.toString()}`.slice(-2_000);
        });
        createInterface({ input: child.stdout }).on("line", (line) => this.hear(line));
        const end = (why: string): void => {
            this.ended ??= new Error(`the sandbox's container ended, and what was reaching into it with it (${why}) ${said}`.trim());
            for (const { reject } of this.pending.values()) {
                reject(this.ended);
            }
            this.pending.clear();
        };
        child.on("error", (error) => end(error.message));
        child.on("close", (code) => end(`exit ${String(code)}`));
        // A request written as the container ends is answered by `close`.
        child.stdin.on("error", () => undefined);
    }

    static async join(container: string, image: string, run: string): Promise<Hand> {
        const args = ["run", "-i", "--rm", "--label", labelOf(run), "--network", `container:${container}`, "--pid", `container:${container}`];
        const hand = new Hand(
            spawn("docker", [...args, "--privileged", "--entrypoint", "sh", image, "-c", START, PROGRAM], { stdio: ["pipe", "pipe", "pipe"] }),
        );
        await hand.waitFor(0, START_MS);
        return hand;
    }

    private hear(line: string): void {
        // SAFETY: hand-program.mjs writes nothing else on stdout.
        const { id, value, error } = JSON.parse(line) as { id: number; value?: unknown; error?: string };
        const waiting = this.pending.get(id);
        this.pending.delete(id);
        if (error === undefined) {
            waiting?.resolve(value);
        } else {
            waiting?.reject(new Error(error));
        }
    }

    private waitFor(id: number, withinMs: number): Promise<unknown> {
        if (this.ended !== undefined) {
            return Promise.reject(this.ended);
        }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`no answer from inside the sandbox in ${String(withinMs)} ms`));
            }, withinMs);
            const settled =
                <T>(settle: (value: T) => void) =>
                (value: T): void => {
                    clearTimeout(timer);
                    settle(value);
                };
            this.pending.set(id, { resolve: settled(resolve), reject: settled(reject) });
        });
    }

    private async do<T>(op: string, request: object = {}, withinMs = 0): Promise<T> {
        const id = this.next++;
        const answer = this.waitFor(id, withinMs + GRACE_MS);
        this.child.stdin.write(`${JSON.stringify({ ...request, id, op })}\n`);
        // SAFETY: each caller below names what hand-program.mjs answers that operation with.
        return (await answer) as T;
    }

    ask(request: Ask): Promise<Answer> {
        return this.do("ask", request, request.timeoutMs ?? 5_000);
    }

    /** A 200's JSON; anything else is an error, for what a case cannot go on without. */
    async json<T>(request: Ask): Promise<T> {
        const { status, body } = await this.ask(request);
        if (status !== 200) {
            throw new Error(`${request.method ?? "GET"} ${request.path ?? request.url ?? ""} answered ${String(status)}: ${body.slice(0, 300)}`);
        }
        // SAFETY: the caller names the shape of the route it asked.
        return JSON.parse(body) as T;
    }

    /** Asks again and again from now on; `watched` reads what came back. */
    async watch(name: string, request: Ask & { readonly everyMs?: number }): Promise<void> {
        await this.do("watch", { ...request, name });
    }

    watched(name: string, options: { readonly stop?: boolean } = {}): Promise<readonly Sample[]> {
        return this.do("watched", { ...options, name });
    }

    download(path: string): Promise<{ readonly status: number; readonly bytes: number; readonly ms: number }> {
        return this.do("download", { path }, 120_000);
    }

    flood(request: Flood): Promise<Flooded> {
        return this.do("flood", request, request.forMs + 30_000);
    }

    processes(): Promise<readonly RunningProcess[]> {
        return this.do("processes");
    }

    /** Every process with its share of memory, in kB (hand-program.mjs `memory` says how it is shared out). */
    memory(): Promise<readonly (RunningProcess & { readonly kb: number })[]> {
        return this.do("memory");
    }

    ready(options: { readonly after?: number; readonly timeoutMs: number }): Promise<Ready> {
        return this.do("ready", options, options.timeoutMs);
    }

    terminal(session: string, timeoutMs: number): Promise<{ readonly opened: boolean; readonly why?: string }> {
        return this.do("terminal", { session, timeoutMs }, timeoutMs);
    }

    async now(): Promise<number> {
        return (await this.do<{ at: number }>("clock")).at;
    }

    /** Sends the signal and says when, on the hand's clock. */
    async signal(pid: number, signal: "SIGKILL" | "SIGSTOP" | "SIGCONT"): Promise<number> {
        return (await this.do<{ at: number }>("signal", { pid, signal })).at;
    }

    async read(path: string): Promise<string | undefined> {
        return (await this.do<{ text?: string }>("read", { path })).text;
    }

    async write(path: string, content: string, mode?: number): Promise<void> {
        await this.do("write", { path, content, ...(mode === undefined ? {} : { mode }) });
    }

    leave(): void {
        this.child.stdin.end();
    }
}
