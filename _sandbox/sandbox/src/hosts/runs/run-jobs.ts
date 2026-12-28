import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { oneLine } from "@intentic/base/one-line";
import type { DeviceRun, RunOutput, RunStart } from "@intentic/sandbox-contract/schemas/run-targets";

// THE JOBS THE APPS VIEW STARTED (sandbox-contract schemas/run-targets.ts, isRunJob): a command that runs here, does its
// work on one of the owner's computers and ends. The computer knows nothing of it, so this sandbox lists it among that
// computer's runs, in the same words: working, or how it ended, with the last line it printed. The last run of each is
// kept until the daemon restarts; one that was stopped leaves nothing to say.

// The longest a job's last line is said on its row; the log has the whole of it.
const SAID_CHARS = 300;

interface Job {
    readonly run: DeviceRun;
    readonly output: string;
}

export interface RunJobs {
    // A run began in this terminal session, in place of the one the session held.
    readonly begin: (session: string, input: RunStart) => void;
    // It ended by itself, having printed `output` (its end, when it is long).
    readonly end: (session: string, code: number, output: string) => void;
    // It was stopped, or is no job's session. Whether there was one to forget.
    readonly forget: (session: string) => boolean;
    readonly on: (device: string) => DeviceRun[];
    // What a run printed, by its id; undefined when no job has that id.
    readonly output: (id: string, ask: { readonly since?: number | undefined; readonly lines: number }) => RunOutput | undefined;
}

// As a terminal leaves it: no colours, and of a line drawn over itself (a progress bar) what it said last.
const linesOf = (output: string): string[] =>
    stripVTControlCharacters(output)
        .split("\n")
        .map((line) => line.trimEnd().split("\r").at(-1) ?? "");

const lastWords = (output: string): string => oneLine(linesOf(output).findLast((line) => line.trim() !== "") ?? "", SAID_CHARS);

export const createRunJobs = (now: () => number = Date.now): RunJobs => {
    const jobs = new Map<string, Job>();
    return {
        begin: (session, { repo, target, device }) => {
            const run: DeviceRun = {
                device,
                id: `job-${randomUUID()}`,
                name: target,
                state: "running",
                said: "",
                startedAt: new Date(now()).toISOString(),
                repo,
                ports: [],
            };
            jobs.set(session, { run, output: "" });
        },
        end: (session, code, output) => {
            const job = jobs.get(session);
            if (job !== undefined) {
                const said = lastWords(output) || `exited with code ${code}`;
                jobs.set(session, { run: { ...job.run, state: "ended", said, exitCode: code, endedAt: new Date(now()).toISOString() }, output });
            }
        },
        forget: (session) => jobs.delete(session),
        on: (device) => [...jobs.values()].filter(({ run }) => run.device === device).map(({ run }) => run),
        output: (id, { since, lines }) => {
            const job = [...jobs.values()].find(({ run }) => run.id === id);
            if (job === undefined) {
                return undefined;
            }
            // All of it comes at once, when the job ends: what a reader has not seen is everything or nothing.
            const seen = since !== undefined && since >= job.output.length;
            return { run: job.run, total: job.output.length, lines: seen ? [] : linesOf(job.output.trimEnd()).slice(-lines) };
        },
    };
};
