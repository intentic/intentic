import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { IC_OS_NO_SCREEN_EXIT } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { z } from "zod";
import type { IcRun } from "../sandboxes.js";
import { answerOf, assertSeeing, notIntenticOs, type OsDeps } from "./os.js";

// ONE `ic os` VERB, CALLED: what the settings tools (settings.ts, pointer.ts, clock.ts) and the drive tools (drives.ts) share. Its exit codes
// said in words, what went to its stdin cut out of what comes back, and a read held to the contract's schema.

// A read of what the machine has now: seconds on a machine that is well.
const READ_DEADLINE_MS = 30_000;
// A change that applies at once: a volume, a screen's mode, a layout, a network forgotten, the radio.
export const CHANGE_DEADLINE_MS = 60_000;

// A verb's own exit code, said in words from what ic printed.
export interface Refusal {
    readonly code: number;
    readonly says: (output: string) => string;
}

export const NO_SCREEN: Refusal = {
    code: IC_OS_NO_SCREEN_EXIT,
    says: (output) =>
        `This device's edition of Intentic OS has no screen (it is the server edition), so it has no displays, keyboard, touchpad or mouse to read or change.\n\n${output}`,
};

interface IcAsk {
    readonly args: string[];
    readonly deadlineMs: number | undefined;
    // Written to ic's stdin: a Wi-Fi password, the one secret any of these verbs takes.
    readonly input?: string | undefined;
    // What did not happen, for a failure ic has no exit code of its own for.
    readonly failed: string;
    readonly refusal?: Refusal;
}

// One `ic os` verb, already allowed. What went to ic's stdin is cut out of what comes back, so even an ic that echoed
// it could not put it into an answer, the chat or the audit log's failure line.
export const icOs = async (deps: OsDeps, ask: IcAsk): Promise<IcRun> => {
    const ran = await deps.ic(ask.args, { deadlineMs: ask.deadlineMs, input: ask.input });
    const run = ask.input === undefined || ask.input === "" ? ran : { ...ran, output: ran.output.replaceAll(ask.input, "<the password>") };
    notIntenticOs(run);
    if (ask.refusal !== undefined && run.code === ask.refusal.code) {
        throw new Error(ask.refusal.says(run.output));
    }
    if (run.code !== 0) {
        throw new Error(`${ask.failed}\n\n${run.output}`);
    }
    return run;
};

// A read: either seeing switch, behind a deadline, ic's one line of JSON read as the contract's.
export const readOs = async <T>(
    scopes: DeviceScopes,
    deps: OsDeps,
    ask: Omit<IcAsk, "deadlineMs"> & { readonly deadlineMs?: number },
    schema: z.ZodType<T>,
): Promise<T> => {
    assertSeeing(scopes);
    const run = await icOs(deps, { deadlineMs: READ_DEADLINE_MS, ...ask });
    return answerOf(run.output, schema, ask.args.join(" "));
};

// ic's own sentence for a refusal: its last line that is not one of its JSON lines.
export const sentenceOf = (output: string): string =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .findLast((line) => line !== "" && !line.startsWith("{")) ?? "";

// What a read answers with: ic's JSON as the contract reads it, passed on as JSON, as os_status is, since a model reads
// keys as well as prose.
export const answerJson = (answer: object): string => JSON.stringify(answer, undefined, 2);

export const SEEING = "Requires 'Run commands' or 'Manage sandboxes on this device'.";
export const MANAGING = "Requires the 'Manage sandboxes on this device' permission.";
