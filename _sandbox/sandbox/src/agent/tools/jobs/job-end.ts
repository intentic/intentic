import { join } from "node:path";
import { untilFileAppears } from "../file-appears.js";
import { MEMORY_KILL_FILE, OUTPUT_FILE, STATUS_BYTES, STATUS_FILE, STOP_REASON_FILE } from "./job-files.js";
import { readRunFile, runDirThere, runFileThere } from "./run-files.js";

// How a background job ended, off the files in its dir (run-files.ts), for the watch its end wakes the conversation by.

export interface JobEnd {
    // The command's exit code, or the daemon's own word for an end with none (job-files.ts NEVER_RAN, LOST).
    readonly status: string;
    // Why it was killed for memory, why it was stopped: each its file's one sentence, where there is one.
    readonly reasons: readonly string[];
    readonly output: string;
}

const OUTPUT_BYTES = 4_000;
const REASON_BYTES = 4_000;

// A SIGKILL's reason can land just after its code: the runner publishes the code the moment the command is gone, and the
// kill's own record (memory-kills.ts) a moment later, so it is given this long before a bare 137 is all there is to say.
const KILLED = "137";
const REASON_WAIT_MS = 3_000;

const textOf = async (dir: string, name: string, bytes: number): Promise<string> => {
    try {
        return (await readRunFile(dir, name, bytes)).text;
    } catch {
        // one that is not there, or stands there as anything but a file, says nothing.
        return "";
    }
};

/** How the job in `dir` ended; `running` while no end is written there, `gone` once the dir is no more. Never throws. */
export const readJobEnd = async (dir: string): Promise<JobEnd | "running" | "gone"> => {
    if (!(await runDirThere(dir))) {
        return "gone";
    }
    if (!(await runFileThere(dir, STATUS_FILE))) {
        return "running";
    }
    const status = (await textOf(dir, STATUS_FILE, STATUS_BYTES)).trim().split("\n")[0] ?? "";
    // Read before the wait below: the dir may go with the jail it is in.
    const output = await textOf(dir, OUTPUT_FILE, OUTPUT_BYTES);
    if (status === KILLED && !(await runFileThere(dir, MEMORY_KILL_FILE))) {
        await untilFileAppears(join(dir, MEMORY_KILL_FILE), REASON_WAIT_MS);
    }
    const said = await Promise.all([MEMORY_KILL_FILE, STOP_REASON_FILE].map((name) => textOf(dir, name, REASON_BYTES)));
    const reasons = said.map((reason) => reason.trim()).filter((reason) => reason !== "");
    return { status, reasons, output };
};
