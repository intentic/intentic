import { z } from "zod";

// THE PROGRAM A DEVICE TOOL'S CALL CARRIES (2026-10-12). A command on somebody's own computer arrives by more doors than
// `run_command`: `app_start` starts a program with arguments, `open` starts whatever its target names (on Linux a
// target with spaces is split into a program and arguments and spawned), `android_shell` hands a line to a phone's
// shell, and the input tools put text where a terminal could run it. The daemon's gate used to know two of those by
// name, the machine's own checks a different few, and `app_start program=powershell args=[…]` slipped past the judge, the
// card and the unattended refusal. These are the ways to lift the command line out of a call's arguments; which tool is
// read which way is its row in the catalogue (devices/device-tools.ts), which both ends read.

/**
 * What a call's program is, which decides how it is read:
 * - `command`: a command line for the machine's own shell, or a program started with arguments; judged as `run_command`.
 * - `phone-command`: a line for an attached phone's shell, judged as the `adb shell` program the machine runs for it.
 * - `app-launch`: an application, URL or document started with nothing to interpret; the ordinary GUI launch, low risk.
 * - `typed`: text put where a terminal could run it (typed, pasted, set into a field).
 */
export type ProgramKind = "command" | "phone-command" | "app-launch" | "typed";

/** The program a tool call carries, as the classifier and the judge read it. */
export interface ProgramReading {
    readonly tool: string;
    readonly kind: ProgramKind;
    /** The command line as a shell would read it. */
    readonly commandLine: string;
    /** The folder it runs in, where the call names one: `cwd` on run_command and app_start. */
    readonly cwd?: string;
    /** The environment on that computer it runs in, where the call names one: run_command's `in` (`wsl:<distro>`, or `windows` from inside a distro). */
    readonly in?: string;
}

// The fields of every reader below. One that is the wrong type reads as absent rather than failing the
// parse: such a call never runs, since the device checks its input against its own schema before anything else.
export const ProgramArgumentsSchema = z.looseObject({
    command: z.string().optional().catch(undefined),
    serial: z.string().optional().catch(undefined),
    program: z.string().optional().catch(undefined),
    args: z.array(z.string()).optional().catch(undefined),
    target: z.string().optional().catch(undefined),
    action: z.string().optional().catch(undefined),
    text: z.string().optional().catch(undefined),
    value: z.string().optional().catch(undefined),
    cwd: z.string().optional().catch(undefined),
    in: z.string().optional().catch(undefined),
    next: z
        .array(z.looseObject({ action: z.string().optional().catch(undefined), text: z.string().optional().catch(undefined) }))
        .optional()
        .catch(undefined),
});
export type ProgramArguments = z.infer<typeof ProgramArgumentsSchema>;

/** Reads the program out of a call's arguments; undefined for a call with nothing in the place it looks. */
export type ProgramReader = (args: ProgramArguments) => Omit<ProgramReading, "tool"> | undefined;

const present = (value: string | undefined): string | undefined => (value === undefined || value.trim() === "" ? undefined : value);

// Where a program runs, as its call names it: the folder, and on run_command the environment. Read for the owner's card
// (both the live permission card and a queued device call show them, since a yes is kept for the call with exactly
// these), never for the classifier.
interface ProgramPlace {
    cwd?: string;
    in?: string;
}
const placeOf = (args: ProgramArguments, environments: boolean): ProgramPlace => {
    const place: ProgramPlace = {};
    const cwd = present(args.cwd);
    if (cwd !== undefined) {
        place.cwd = cwd;
    }
    const environment = environments ? present(args.in) : undefined;
    if (environment !== undefined) {
        place.in = environment;
    }
    return place;
};

// A program by the name it is known by (`rm`, `powershell`), not the path or the `.exe` it was started through.
const programName = (program: string): string => (program.split(/[/\\]/).at(-1) ?? program).replace(/\.exe$/i, "");

/**
 * The program and its arguments as the one command line they amount to: the program by its name, each argument quoted
 * only where a shell would need it, so the line reads the way a person would type it.
 */
export const commandLineOf = (program: string, args: readonly string[]): string =>
    [
        programName(program),
        ...args.map((arg) => (arg === "" || /[\s'"|;&<>()$`\\]/.test(arg) ? (arg.includes("'") ? `"${arg}"` : `'${arg}'`) : arg)),
    ].join(" ");

// A phone's serial as adb prints one (a USB serial, `ip:port`, an mDNS name), and nothing else: a serial is spliced into
// the program judged below, where a `#` or a quote in it could make the command after it read as inert.
const ADB_SERIAL = /^[\w.:-]+$/;

// A URL, or `www.`/`mailto:` which the machine opens the same way (desktop-automation's looksLikeUrl).
const URL_TARGET = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)/i;

/** `command`, for the machine's own shell. */
export const shellCommand: ProgramReader = (args) => {
    const line = present(args.command);
    return line === undefined ? undefined : { kind: "command", commandLine: line, ...placeOf(args, true) };
};

/** `command`, run as `adb [-s serial] shell <command>`. */
export const phoneShellCommand: ProgramReader = ({ command, serial }) => {
    const line = present(command);
    if (line === undefined) {
        return undefined;
    }
    return { kind: "phone-command", commandLine: `adb ${serial !== undefined && ADB_SERIAL.test(serial) ? `-s ${serial} ` : ""}shell ${line}` };
};

/** `program` and `args`. */
export const startedProgram: ProgramReader = (call) => {
    const started = present(call.program);
    if (started === undefined) {
        return undefined;
    }
    const args = call.args ?? [];
    // With nothing to interpret it is a launch; with arguments it is a command by another door, whatever the
    // program is: `rm -rf ~`, `curl … | sh` and `powershell -c …` read the same here as in run_command.
    return { kind: args.length === 0 ? "app-launch" : "command", commandLine: commandLineOf(started, args), ...placeOf(call, false) };
};

/** `target`, an application, a path or a URL. */
export const openedTarget: ProgramReader = ({ target }) => {
    const opened = present(target);
    if (opened === undefined) {
        return undefined;
    }
    // A URL or a single word (an application name, a file path) is opened. A target with spaces that is not a URL
    // can be split into a program and arguments and spawned, so it is read as the command it may be.
    return { kind: URL_TARGET.test(opened) || !/\s/.test(opened.trim()) ? "app-launch" : "command", commandLine: opened };
};

/** Text put into `field`, by a call of one of `actions`; by every call of a tool that has none. */
export const typedText =
    (field: "text" | "value", ...actions: readonly string[]): ProgramReader =>
    (args) => {
        const typed = actions.length === 0 || (args.action !== undefined && actions.includes(args.action)) ? present(args[field]) : undefined;
        return typed === undefined ? undefined : { kind: "typed", commandLine: typed };
    };

/**
 * Everything one call types, its further steps (`next`) with it, as what a terminal would be given: text typed in two steps
 * is one line, and whatever is done between two texts ends the one before, as a text that replaces it does (`set_text`).
 */
export const typedInSteps: ProgramReader = ({ action, text, next = [] }) => {
    const typed = [{ action, text }, ...next].map((step) => (step.action === "type" ? (step.text ?? "") : step.action === "set_text" ? `\n${step.text ?? ""}` : "\n")).join("");
    return typed.trim() === "" ? undefined : { kind: "typed", commandLine: typed.replace(/^\n+/, "").replace(/\n+$/, "\n") };
};
