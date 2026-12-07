import { within } from "@intentic/base/async";
import { onFileChange } from "./file-changes.js";

// WAITING ON A PROGRAM app_start STARTED, SO AN AGENT ASKS ONCE INSTEAD OF CALLING app_logs AGAIN AND AGAIN (2026-10-20).
// Each wait ends on the event it is about: a line landing in the log (the folder watch) or the program's own exit. The
// timers here are a cap (the caller's timeout) and a slow fallback for the cases with no event to hear.

// A re-read of the log this often whatever the watch says: fs.watch is silent on some file systems (network drives,
// some WSL mounts), and a missed event must cost at most this much, never the whole timeout.
export const LOG_FALLBACK_MS = 2_000;
// How often a run this agent holds no handle for (started by an earlier agent, or inside Windows Sandbox) is looked at:
// a stranger's exit raises no event here, so this check is the only way to see it.
const END_FALLBACK_MS = 500;

// The startup window measures the process's exit, not the time its registry write takes. Once it exits inside that
// window, wait for the record too so the answer includes its exit code even on a busy disk.
export const waitForEarlyExit = async (exit: Promise<unknown>, recorded: Promise<unknown>, timeoutMs: number): Promise<boolean> => {
    if (!(await within(exit.then(() => true), timeoutMs, false))) {
        return false;
    }
    await recorded;
    return true;
};

export type LogWaitOutcome = "matched" | "ended" | "timeout";

export interface LogWait {
    readonly path: string;
    readonly pattern: RegExp;
    readonly timeoutMs: number;
    // The log's current text (its tail); answers "" while there is none.
    readonly read: () => Promise<string>;
    // Settles when the program has ended: no line will come after that, so the wait need not run to its timeout.
    readonly ended?: Promise<unknown> | undefined;
}

type LogReadState =
    | { readonly kind: "idle" }
    | { readonly kind: "reading"; rerun: "nothing" | "changed" | "ended" }
    | { readonly kind: "done" };

// Answers on the first read that matches, re-reading on every change the watch reports. One read runs at a time; a
// change during a read asks for one more, so the line that landed mid-read is not missed.
export const waitForLogMatch = async ({ path, pattern, timeoutMs, read, ended }: LogWait): Promise<LogWaitOutcome> =>
    await new Promise((resolve) => {
        let state: LogReadState = { kind: "idle" };
        const stops: (() => void)[] = [];
        const finish = (outcome: LogWaitOutcome): void => {
            if (state.kind === "done") {
                return;
            }
            state = { kind: "done" };
            for (const stop of stops) {
                stop();
            }
            resolve(outcome);
        };
        const drain = async (reading: Extract<LogReadState, { kind: "reading" }>, final: boolean): Promise<void> => {
            for (;;) {
                // allow(silent-catch): a log unreadable for now (being rotated, locked on Windows) is read again on the next change.
                const text = await read().catch(() => "");
                if (state !== reading) {
                    return;
                }
                if (pattern.test(text)) {
                    finish("matched");
                    return;
                }
                if (final) {
                    finish("ended");
                    return;
                }
                if (reading.rerun === "nothing") {
                    state = { kind: "idle" };
                    return;
                }
                final = reading.rerun === "ended";
                reading.rerun = "nothing";
            }
        };
        const check = async (final = false): Promise<void> => {
            if (state.kind === "done") {
                return;
            }
            if (state.kind === "reading") {
                state.rerun = final || state.rerun === "ended" ? "ended" : "changed";
                return;
            }
            const reading: Extract<LogReadState, { kind: "reading" }> = { kind: "reading", rerun: "nothing" };
            state = reading;
            await drain(reading, final);
        };
        const cap = setTimeout(() => finish("timeout"), timeoutMs);
        // allow(product-polling): fs.watch is silent on network drives and some WSL mounts; this bounds a missed
        // event's cost, only for the length of one wait a tool call asked for
        const fallback = setInterval(() => void check(), LOG_FALLBACK_MS);
        stops.push(() => clearTimeout(cap), () => clearInterval(fallback));
        const unwatch = onFileChange(path, () => void check());
        if (unwatch !== undefined) {
            stops.push(unwatch);
        }
        // Watching before the first read: a line written between the two is then heard rather than lost.
        void check();
        // The last read after the end, for output flushed as the program exited.
        void ended?.then(() => check(true), () => check(true));
    });

export interface EndWait {
    readonly timeoutMs: number;
    // The run's own exit (the child's `exit` event and its record written) when this agent started it.
    readonly exit?: Promise<unknown> | undefined;
    // Whether the run has ended, by its record and pid: for a run with no exit to hear.
    readonly isEnded: () => Promise<boolean>;
    readonly fallbackMs?: number | undefined;
    // Ends the wait early, answering as things stand: for a caller that got what it waited for another way.
    readonly signal?: AbortSignal | undefined;
}

// Whether the run ended within the timeout. A run this agent holds is answered by its exit event; any other is looked
// at every `fallbackMs`, there being nothing to hear from it.
export const waitForEnd = async ({ timeoutMs, exit, isEnded, fallbackMs = END_FALLBACK_MS, signal }: EndWait): Promise<boolean> => {
    if (await isEnded()) {
        return true;
    }
    await new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(cap);
            clearInterval(look);
            signal?.removeEventListener("abort", finish);
            resolve();
        };
        const cap = setTimeout(finish, timeoutMs);
        const look =
            exit === undefined
                // allow(product-polling): a run this agent holds no handle for (an earlier agent's, or inside Windows
                // Sandbox) raises no exit event here; only for the length of one wait a tool call asked for
                ? setInterval(() => void isEnded().then((gone) => gone && finish(), () => undefined), fallbackMs)
                : undefined;
        void exit?.then(finish, finish);
        if (signal?.aborted === true) {
            finish();
        }
        signal?.addEventListener("abort", finish);
    });
    return await isEnded();
};
