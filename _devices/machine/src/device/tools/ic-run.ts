import { spawn } from "node:child_process";
import { plural } from "@intentic/base/format";
import { stopProcessTree } from "@intentic/base/process";
import { explain, homeDir } from "@intentic/local-agent";
import { EVENTS_ENV, type IcEvent, type IcLine, icLine } from "@intentic/sandbox-run/ic-events";
import { ensureCurrentIc, icCandidates } from "./ic-binary.js";
import { aroundIcRun } from "./listing/ic-readings.js";

// One run of the `ic` command, as this agent starts it: which installed copy, its lines as they are printed, its deadline,
// and its answer. What to run, and what it means, is the caller's (sandboxes.ts and the rest).

// One stream's chunks back into its lines. A pipe hands over whatever it has, so a chunk may end mid-line: the tail is
// held until its newline arrives (or the stream ends), and a blank line is a line like any other, since a log's
// spacing is part of what it says. Only the empty remainder after a final newline is not a line. Pure, so the
// boundaries are asserted without a child. `breaks` is for output that redraws a line with a bare CR.
interface LineSplitter {
    readonly push: (chunk: string) => void;
    readonly end: () => void;
}
export const lineSplitter = (onLine: (line: string) => void, breaks = /\r?\n/): LineSplitter => {
    let partial = "";
    return {
        push: (chunk) => {
            const parts = (partial + chunk).split(breaks);
            partial = parts.pop() ?? "";
            for (const line of parts) {
                onLine(line);
            }
        },
        end: () => {
            // A CR the chunk boundary split from its LF.
            const last = partial.replace(/\r$/, "");
            partial = "";
            if (last !== "") {
                onLine(last);
            }
        },
    };
};

/** Takes a flow's lines as they are printed, each with what it says where ic said it in events. */
export type LineSink = (line: string, said?: { readonly event: IcEvent }) => void;

// What one `ic` run answered: its exit code, every line it printed on either stream, and whether it outlived the
// deadline its caller gave it and was stopped.
export interface IcRun {
    readonly code: number;
    readonly output: string;
    readonly timedOut?: boolean;
}

// A deadline in the words a log line says it in.
export const spanOf = (ms: number): string => (ms >= 60_000 ? plural(Math.round(ms / 60_000), "minute") : plural(Math.round(ms / 1_000), "second"));

// How long a stopped run's process group has to leave after SIGTERM before it is killed outright.
const STOP_GRACE_MS = 10_000;

interface IcRunOptions {
    readonly deadlineMs?: number | undefined;
    readonly input?: string | undefined;
    readonly events?: boolean;
}

// One long child process, narrated as it goes. Every line is handed to `onLine` the moment it arrives, and the same
// lines are collected into the answer a caller reports at the end. Both streams go to one place: `ic` writes progress
// to stdout and diagnostics to stderr. `missing` is ENOENT alone — the program isn't there — which the caller answers
// for, since only it knows what was supposed to be at that path.
// On POSIX the child gets a process group of its own: a signal meant for the agent's group (a supervisor stopping it, a
// terminal's Ctrl-C) never reaches an ic that has parked a container and not yet started its replacement. Nothing here
// ever kills it either, when the link or request that asked goes away: the swap finishes, and the probation watch
// judges it. The one exception is a `deadlineMs` its caller set, which only a background round does (the keeper's fix,
// where a Docker Desktop that never comes up must not hold every later round): past it the run is stopped and answers
// `timedOut`. Windows has no groups to leave, and a detached child there would get a console window.
// `input`, when a caller has one, is written to ic's stdin and the stream ended, so ic reads it to its end: the way a
// secret reaches it (a Wi-Fi password, `--password-stdin`), since a command line is readable by anyone on the machine.
// Without it ic's stdin is left as it always was.
// `events` asks ic to say what it does in events (@intentic/sandbox-run/ic-events), each heard as the lines it stands for:
// a stop is several, and its event goes with the first. An older ic answers in the plain lines alone.
const runStreamed = (
    binary: string,
    args: readonly string[],
    onLine: LineSink,
    env: Readonly<Record<string, string>>,
    { deadlineMs, input, events = false }: IcRunOptions,
): Promise<IcRun | "missing"> => {
    const lines: string[] = [];
    const take = (line: string): void => {
        const { text, event }: IcLine = events ? icLine(line) : { text: line };
        for (const [at, each] of text.split("\n").entries()) {
            lines.push(each);
            onLine(each, event === undefined || at > 0 ? undefined : { event });
        }
    };
    // One splitter per stream: the two interleave, and a partial line belongs to the stream that began it.
    const out = lineSplitter(take);
    const err = lineSplitter(take);
    const flush = (): void => {
        out.end();
        err.end();
    };
    return new Promise((resolve) => {
        const asked = events ? { [EVENTS_ENV]: "1" } : {};
        const child = spawn(binary, [...args], { windowsHide: true, env: { ...process.env, ...env, ...asked }, detached: process.platform !== "win32" });
        if (input !== undefined) {
            // An ic that exits without reading it (one too old to know the flag) is answered by its exit code, not by
            // an EPIPE thrown here.
            child.stdin.on("error", () => undefined);
            child.stdin.end(input);
        }
        let missing = false;
        let timedOut = false;
        const deadline =
            deadlineMs === undefined
                ? undefined
                : setTimeout(() => {
                      timedOut = true;
                      // With whatever it started: its process group on POSIX, its process tree on Windows.
                      void stopProcessTree(child, STOP_GRACE_MS);
                  }, deadlineMs);
        const answer = (code: number): IcRun => {
            clearTimeout(deadline);
            if (timedOut) {
                lines.push(`ic did not finish within ${spanOf(deadlineMs ?? 0)} and was stopped.`);
            }
            return timedOut ? { code, output: lines.join("\n"), timedOut } : { code, output: lines.join("\n") };
        };
        child.stdout.setEncoding("utf8").on("data", out.push);
        child.stderr.setEncoding("utf8").on("data", err.push);
        // Any error other than ENOENT is a real failure and is reported as the run's own.
        child.on("error", (error: NodeJS.ErrnoException) => {
            missing = error.code === "ENOENT";
            flush();
            if (!missing) {
                take(String(error.message));
            }
            clearTimeout(deadline);
            resolve(missing ? "missing" : answer(1));
        });
        child.on("close", (code) => {
            flush();
            resolve(missing ? "missing" : answer(code ?? 1));
        });
    });
};

// An `ic` run, over the install locations in order: ENOENT means that candidate is not installed, so the next one is
// tried rather than the run being failed. Exported for the auto-prepare tick. `deadlineMs` bounds a background round's
// run (see runStreamed); every flow a person or a sandbox asked for leaves it unset. `input` goes to ic's stdin (see
// runStreamed), never into its argv or a line of any log.
export const runIc = async (
    args: readonly string[],
    onLine: LineSink,
    env: Readonly<Record<string, string>> = {},
    options: IcRunOptions = {},
): Promise<IcRun> => {
    await ensureCurrentIc();
    const run = await aroundIcRun(args, async () => await onFirstIc(async (binary) => await runStreamed(binary, args, onLine, env, options)));
    if (run === "missing") {
        throw new Error(
            "This device has no `ic` command, so its sandboxes can't be updated or removed from here. Re-run the sandbox's install command on it to get one.",
        );
    }
    return run;
};

// What `start` makes of the first installed `ic`: "missing" is ENOENT, that candidate is not installed and the next is
// tried, and the answer when none is.
export const onFirstIc = async <T>(start: (binary: string) => Promise<T | "missing">): Promise<T | "missing"> => {
    for (const binary of icCandidates(process.platform, homeDir())) {
        const answer = await start(binary);
        if (answer !== "missing") {
            return answer;
        }
    }
    return "missing";
};

// The same `ic`, run in a person's own terminal (`intentic-machine sandbox …`): its streams are the terminal's, so its
// prompts, colours and JSON reach them untouched, and it stays in the terminal's process group, where Ctrl-C belongs to
// the person watching. Answers ic's exit code.
export const runIcAttached = async (args: readonly string[]): Promise<number> => {
    await ensureCurrentIc();
    const code = await aroundIcRun(args, async () => await onFirstIc(async (binary) => await attachedTo(binary, args)));
    if (code === "missing") {
        throw new Error(explain("This device has no ic command.", "no ic was found where this agent installs it.", "run a sandbox's install command on this device again."));
    }
    return code;
};

const attachedTo = async (binary: string, args: readonly string[]): Promise<number | "missing"> =>
    await new Promise((resolve, reject) => {
        const child = spawn(binary, [...args], { stdio: "inherit", windowsHide: true });
        child.once("error", (error: NodeJS.ErrnoException) => {
            // A binary that is there and will not start is this run's stop (cli-ui.ts), said in its own words.
            if (error.code === "ENOENT") {
                resolve("missing");
            } else {
                reject(error);
            }
        });
        child.once("close", (exit) => resolve(exit ?? 1));
    });
