import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { IC_OS_NO_SCREEN_EXIT, IC_OS_NOT_INTENTIC_OS_EXIT, INTENTIC_OS_RELEASE_PATH } from "@intentic/sandbox-contract/schemas/intentic-os";
import { prettifyError, type z } from "zod";
import { assertReadable } from "../../policy.js";
import { type IcRun, runIc } from "../ic-run.js";

// ONE `ic os` VERB, CALLED: what the OS tools (os.ts), the settings tools (settings.ts, pointer.ts, clock.ts,
// bluetooth.ts, printers.ts, scanners.ts, brightness.ts) and the drive tools (drives.ts) share. Its exit codes
// said in words, what went to its stdin cut out of what comes back, and a read held to the contract's schema.

/** One `ic os` run: a bounded read when `deadlineMs` is set, else a flow left to finish (a download, a reboot).
 *  `input` goes to ic's stdin, for a secret that must not be in its argv (settings.ts, a Wi-Fi password). `onLine` hears
 *  each line as ic prints it, for a run that says something a person needs before it ends (bluetooth.ts). */
type OsIc = (
    args: readonly string[],
    options: {
        readonly deadlineMs?: number | undefined;
        readonly input?: string | undefined;
        readonly onLine?: ((line: string) => void) | undefined;
    },
) => Promise<IcRun>;

const runOsIc: OsIc = async (args, { deadlineMs, input, onLine }) => await runIc(args, (line) => onLine?.(line), {}, { deadlineMs, input });

// What `ic os` says on a machine that is not Intentic OS. The tools are not offered there, so this is a release.json
// that went missing under a running agent.
const notIntenticOs = (run: IcRun): void => {
    if (run.code === IC_OS_NOT_INTENTIC_OS_EXIT) {
        throw new Error(
            `This device is not running Intentic OS (it has no ${INTENTIC_OS_RELEASE_PATH}), so it has no OS for ic to manage.\n\n${run.output}`,
        );
    }
};

// ic prints its one line of JSON last (a note, if any, goes before it on stderr): read and checked, never trusted.
export const answerOf = <T>(output: string, schema: z.ZodType<T>, verb: string): T => {
    const line = output
        .split(/\r?\n/)
        .map((text) => text.trim())
        .findLast((text) => text.startsWith("{"));
    let json: unknown;
    try {
        json = line === undefined ? undefined : JSON.parse(line);
    } catch {
        // a line that is not JSON is the same answer as none, said below with ic's own output
        json = undefined;
    }
    const read = schema.safeParse(json);
    if (!read.success) {
        throw new Error(
            `The ic on this device did not answer \`ic ${verb}\` in the shape this agent reads${json === undefined ? "" : ` (${prettifyError(read.error)})`}. Re-run the sandbox's install command on it to update ic.\n\n${output}`,
        );
    }
    return read.data;
};

// The line ic ended on, which says what it did ("staged 2026.10.14.0", "already up to date").
const lastLine = (output: string): string | undefined =>
    output
        .split(/\r?\n/)
        .findLast((line) => line.trim() !== "")
        ?.trim();
export const said = (run: IcRun, fallback: string): string => lastLine(run.output) ?? fallback;

export interface OsDeps {
    readonly ic: OsIc;
}
export const OS_DEPS: OsDeps = { ic: runOsIc };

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
        `This device's edition of Intentic OS has no screen (it is the server edition), so it has no displays, keyboard, touchpad, mouse or Bluetooth to read or change.\n\n${output}`,
};

interface IcAsk {
    readonly args: string[];
    readonly deadlineMs: number | undefined;
    // Written to ic's stdin: a password, of a Wi-Fi network or a printer, the one secret any of these verbs takes.
    readonly input?: string | undefined;
    // What did not happen, for a failure ic has no exit code of its own for.
    readonly failed: string;
    readonly refusal?: Refusal | readonly Refusal[];
    readonly onLine?: (line: string) => void;
}

// One `ic os` verb, already allowed. What went to ic's stdin is cut out of what comes back, so even an ic that echoed
// it could not put it into an answer, the chat or the audit log's failure line.
export const icOs = async (deps: OsDeps, ask: IcAsk): Promise<IcRun> => {
    const ran = await deps.ic(ask.args, { deadlineMs: ask.deadlineMs, input: ask.input, onLine: ask.onLine });
    const run = ask.input === undefined || ask.input === "" ? ran : { ...ran, output: ran.output.replaceAll(ask.input, "<the password>") };
    notIntenticOs(run);
    const refusal = [ask.refusal ?? []].flat().find(({ code }) => code === run.code);
    if (refusal !== undefined) {
        throw new Error(refusal.says(run.output));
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
    assertReadable(scopes, "sandboxes");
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
