import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../composition.js";
import { plainText } from "@intentic/base/plain-text";
import { markCheckRunning } from "../workspace/deps/checks-in-flight.js";
import { insideRel } from "@intentic/base/contained";

// Engine under the push run (git/ops/push-run.ts), the one command the daemon runs in a watched terminal: an edit check
// (file-edited.ts) and a turn check (agent/run/turn-checks.ts) run as plain children, and nothing runs after work lands.
// A real tmux terminal, a ceiling that times out to `failed` rather than silence, a kill that tags itself timeout or
// cancel while the difference is visible, and a plain-text tail with escape codes resolved before the cap.

// `passed`/`failed` are verdicts about the work; `error` means the command never ran, so nobody should be sent to fix
// anything.
export interface RuleCommandRun {
    readonly status: "passed" | "failed" | "error" | "cancelled";
    readonly exitCode?: number;
    readonly timedOut?: boolean;
    readonly output: string;
}

export type RuleCommandDeps = Pick<Services, "logger" | "terminalRun" | "workspace">;

// A check that runs on the main tree builds the project there, emptying output dirs the repo may track: the review
// holds those rows back for as long as the window is open (checks-in-flight.ts). Returns the call that closes it. An
// isolated turn's own worktree lies outside the workspace and is reviewed against its branch rather than scanned, so
// it opens no window and closes nothing.
const openCheckWindow = (root: string, cwd: string): (() => void) => {
    const project = insideRel(root, cwd);
    return project === undefined ? () => undefined : markCheckRunning(project);
};

export interface RuleCommandRequest {
    readonly command: string;
    // Counted from the command's start: time spent queued in its session is never charged to it.
    readonly timeoutMs: number;
    readonly cwd: string;
    // Tmux session/window for the run; watchability is the caller's call (terminalRun.visible).
    readonly session: string;
    readonly window: string;
    // Said in the pane under the command's echo (terminal-run.ts); never part of the output.
    readonly note?: string | undefined;
    // Bytes of trailing output kept for whoever quotes the result.
    readonly outputBytes: number;
    // The caller's own cancel, distinct from the timeout ceiling below.
    readonly signal?: AbortSignal | undefined;
    // Fires once the command is actually running (not queued behind another) in its terminal.
    readonly onStarted?: (() => void) | undefined;
}

export const runRuleCommand = async (deps: RuleCommandDeps, request: RuleCommandRequest): Promise<RuleCommandRun> => {
    const { logger, terminalRun, workspace } = deps;
    // Already aborted fires no `abort` event; checked before destructuring so a listener isn't attached too late.
    if (request.signal?.aborted === true) {
        return { status: "cancelled", output: "" };
    }
    const { command, timeoutMs, cwd, session, window, note, outputBytes, signal, onStarted } = request;
    const abort = new AbortController();
    let timedOut = false;
    let watchdog: NodeJS.Timeout | undefined;
    let checkDone = (): void => undefined;
    // The ceiling and the check window belong to the run, so both begin when the session's queue lets the command start.
    const started = (): void => {
        checkDone = openCheckWindow(workspace.root, cwd);
        // Unref'd so a rule's watchdog never keeps the daemon alive alone.
        watchdog = setTimeout(() => {
            timedOut = true;
            logger.warn({ command, timeoutMs }, "rule: command timed out, killing");
            abort.abort();
        }, timeoutMs);
        watchdog.unref();
        onStarted?.();
    };
    const relay = (): void => abort.abort();
    signal?.addEventListener("abort", relay, { once: true });
    const tail = (text: string): string => plainText(text).slice(-outputBytes);
    try {
        const { code, output } = await terminalRun.tryRun(session, command, { cwd, window, note, signal: abort.signal, onStarted: started });
        return { status: code === 0 ? "passed" : "failed", exitCode: code, output: tail(output) };
    } catch (cause) {
        // Not our abort: the command never ran, so `error`, not `failed`; nothing was learned to send someone to fix.
        if (!abort.signal.aborted) {
            return { status: "error", output: tail(`${command}: ${errorMessage(cause)}`) };
        }
        // A watchdog kill is a timeout, not a cancellation; buffered pane output is not a verdict, so it's dropped.
        if (timedOut) {
            return { status: "failed", timedOut: true, output: "" };
        }
        return { status: signal?.aborted === true ? "cancelled" : "error", output: "" };
    } finally {
        clearTimeout(watchdog);
        signal?.removeEventListener("abort", relay);
        // However the run ended, including killed: a window left open would hide the repo's build outputs for good.
        checkDone();
    }
};
