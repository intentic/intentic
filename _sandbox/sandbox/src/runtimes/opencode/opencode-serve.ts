import { randomBytes } from "node:crypto";
import { within } from "@intentic/base/async";
import { spawnAs } from "../../workload/workload-class.js";

// Starting and stopping the daemon's own `opencode serve`. OpenCode 2's client ships no spawner, and its CLI otherwise
// prefers one shared background server per user, which reads none of the caller's environment; so the daemon starts a
// private server itself, on loopback, with the environment it needs, and owns its pid from the first instant.

// How long `opencode serve` gets to print its listening line; a cold spawn on a loaded host can take seconds.
const BOOT_TIMEOUT_MS = 60_000;

// A server still there after the grace is killed outright: on CI one ran the signal handlers it had installed, which
// took themselves off, and stayed up and idle until a SIGKILL ended it at once (run 37232648385). The kill goes through
// the daemon's own handle on its child, which signals nothing once the child has exited, so a pid the kernel has since
// handed to something else is never reached.
const STOP_GRACE_MS = 3_000;
const STOP_TIMEOUT_MS = 10_000;

// How much of the server's own output is kept, for the sentence a failed boot ends in.
const OUTPUT_TAIL_CHARS = 4_000;

// What the server prints once it accepts connections (2.0.26: `server listening on http://127.0.0.1:41235`). Read to the
// line's end: a pipe can hand the line over in two reads, and the first may stop partway through the port.
export const LISTENING = /listening on (http:\/\/\S+)\r?\n/u;

// How long a server that exited before it was ready gets for its pipes to close, which is what says all it printed has
// been read. Bounded, since anything it started that kept a pipe open would hold them open for as long as it runs.
const LAST_WORDS_MS = 500;

/** Port 0 lets the kernel pick a free one, which the listening line then names. */
export const SERVE_ARGS = ["serve", "--hostname", "127.0.0.1", "--port", "0"] as const;

export interface ServeRequest {
    // The `opencode` binary to run.
    readonly binary: string;
    // Added to the daemon's own environment for this child only.
    readonly env: Readonly<Record<string, string>>;
    readonly timeoutMs?: number;
}

export interface ServedServer {
    readonly url: string;
    // The HTTP basic credential every request to this server carries; minted per boot.
    readonly headers: Readonly<Record<string, string>>;
    readonly running: () => boolean;
    // Settles once the process has exited, however it did, with a sentence saying how.
    readonly exited: Promise<string>;
    // Signals the process alone; does nothing once it has exited. Waiting for the exit is waitForExit's.
    readonly kill: (signal: NodeJS.Signals) => void;
}

export type SpawnServer = (request: ServeRequest) => Promise<ServedServer>;

/**
 * Starts `opencode serve` on loopback and resolves once it prints its address. A server that exits or stays silent
 * first is killed and the boot rejects with the tail of what it printed, the only account of why there is.
 */
export const spawnOpencodeServe: SpawnServer = async ({ binary, env, timeoutMs = BOOT_TIMEOUT_MS }) => {
    // OpenCode answers every request with a 401 unless it carries this; nothing but this daemon is handed it.
    const password = randomBytes(24).toString("base64url");
    const child = spawnAs({ class: "agentRuntime", spawnDepth: 0 }, binary, [...SERVE_ARGS], {
        env: { ...process.env, ...env, OPENCODE_SERVER_PASSWORD: password },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let running = true;
    // Heard from the moment of the spawn, so a stop that starts later still meets an exit that already happened.
    const exited = new Promise<string>((resolve) =>
        child.once("exit", (code, signal) => {
            running = false;
            resolve(`OpenCode's server exited (${endingOf(code, signal)}).${tail(output)}`);
        }),
    );
    // Drained for the server's whole life: a pipe nobody reads fills, and the server then blocks on its next log line.
    const keep = (chunk: Buffer): void => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error(`OpenCode did not start within ${String(Math.round(timeoutMs / 1000))}s.${tail(output)}`));
        }, timeoutMs);
        timer.unref();
        const listening = (): void => {
            const match = LISTENING.exec(output);
            if (match?.[1] !== undefined) {
                clearTimeout(timer);
                child.stdout.off("data", listening);
                child.stderr.off("data", listening);
                resolve(match[1]);
            }
        };
        child.stdout.on("data", listening);
        child.stderr.on("data", listening);
        child.once("error", (error) => {
            clearTimeout(timer);
            reject(new Error(`OpenCode could not be started: ${error.message}`));
        });
        child.once("exit", (code, signal) => {
            clearTimeout(timer);
            // The exit can arrive before the last of its output does, and that output is the only account of why.
            const fail = (): void => reject(new Error(`OpenCode exited before it was ready (${endingOf(code, signal)}).${tail(output)}`));
            const unread = setTimeout(fail, LAST_WORDS_MS);
            unread.unref();
            child.once("close", () => {
                clearTimeout(unread);
                fail();
            });
        });
    });
    return {
        url,
        headers: credentialOf(password),
        running: () => running,
        exited,
        kill: (signal) => void child.kill(signal),
    };
};

/** The HTTP basic credential OpenCode takes its server's password as. */
export const credentialOf = (password: string): { readonly authorization: string } => ({ authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` });

const endingOf = (code: number | null, signal: NodeJS.Signals | null): string => signal ?? `code ${String(code)}`;

export const tail = (output: string): string => {
    const trimmed = output.trim();
    return trimmed === "" ? "" : ` It said: ${trimmed.slice(-1_000)}`;
};

/**
 * Waits for a stopped server to be gone, killing it once the grace runs out; rejects if even that does not end it within
 * the stop's bound. Its exit is heard, not looked for: the wait ends the moment the process does.
 */
export const waitForExit = async ({ exited, kill }: Pick<ServedServer, "exited" | "kill">): Promise<void> => {
    const gone = exited.then(() => true);
    if (await within(gone, STOP_GRACE_MS, false)) {
        return;
    }
    kill("SIGKILL");
    if (!(await within(gone, STOP_TIMEOUT_MS - STOP_GRACE_MS, false))) {
        throw new Error("OpenCode's previous runtime has not finished stopping. Retry once it exits.");
    }
};

/**
 * How many turns hold the server and when anything last used it, and the one timer that stops it once it has sat idle
 * for the whole span (`idleMs`). Each use, hold and letting go re-arms it for the moment that span would end,
 * or clears it while anything holds the server, so nothing runs while it waits: it fires once, when the server is due
 * to go. `state` says what else holds the server (a boot to stop, session judges).
 */
export const idleStop = (idleMs: number, state: () => { readonly booted: boolean; readonly judges: number }, stop: () => void) => {
    let turns = 0;
    let lastAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const rearm = (): void => {
        clearTimeout(timer);
        timer = undefined;
        const { booted, judges } = state();
        if (!booted || turns > 0 || judges > 0) {
            return;
        }
        timer = setTimeout(stop, Math.max(0, lastAt + idleMs - Date.now()));
        timer.unref();
    };
    return {
        turns: (): number => turns,
        rearm,
        // Something used the server (a call, an acquisition): the span restarts from now.
        touch: (): void => {
            lastAt = Date.now();
            rearm();
        },
        hold: (): void => {
            turns += 1;
            rearm();
        },
        letGo: (): void => {
            turns -= 1;
            lastAt = Date.now();
            rearm();
        },
        cancel: (): void => {
            clearTimeout(timer);
            timer = undefined;
        },
    };
};
export type IdleStop = ReturnType<typeof idleStop>;
