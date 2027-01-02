import { inertRegions, isLive } from "../text/shell-regions.js";
import type { CommandSpan } from "./command-classes.js";

// A SHELL COMMAND THAT STARTS, STOPS OR REPLACES A SANDBOX CONTAINER (2026-10-12). `ic sandbox restart work` and
// `docker stop intentic-sandbox-work` end the same turns the device tools manage_sandbox and swap_sandbox end, but they
// arrive as text in run_command, where no tool name says what they are. This reads that text once, for both ends that
// have to answer it: the daemon, which asks the owner before an agent cuts the sandbox it runs in while others are
// working (hosts/host-restart-guard.ts), and the device agent, whose "Manage sandboxes" switch decides whether anything
// may do this at all (the machine's tools/shell.ts). The same verbs and the same wording, so a command and the tool
// that does the same job cannot drift apart.
//
// (2026-10-13) On Intentic OS the machine itself is managed the same way: `ic os update|rollback|reboot|shutdown|channel`, and
// the system's own `os stage|back|restart|off` under it, change what the whole box boots, and the ones that restart it stop
// every sandbox on it at once. They are read here as the os_* device tools' twins, under the same switch.

/** The sandbox operations a command can name, in the words `ic sandbox` spells them, and the OS ones in `ic os`'s. */
export type SandboxPowerOp =
    | "start"
    | "stop"
    | "restart"
    | "sleep"
    | "remove"
    | "update"
    | "prepare"
    | "rebuild"
    // The approved environment put into the running sandbox; it restarts nothing.
    | "apply"
    | "rollback"
    | "dev"
    | "resize"
    | "restore"
    | "connect"
    // The machine's OS (Intentic OS), in `ic os`'s verbs; the system's own `os` spelling reads as the same op.
    | "os-update"
    | "os-rollback"
    | "os-reboot"
    // It stays off until someone presses its power button; `ic` refuses it to an agent's command (reboot.blood).
    | "os-shutdown"
    | "os-channel";

/** The owner's own word for an operation, as a card or a refusal says it ("<doing> this sandbox now?"). */
export const SANDBOX_POWER_DOING = {
    start: "Start",
    stop: "Stop",
    restart: "Restart",
    sleep: "Stop",
    remove: "Remove",
    update: "Update",
    prepare: "Prepare an update for",
    rebuild: "Rebuild",
    apply: "Apply the approved environment to",
    rollback: "Revert",
    dev: "Update",
    resize: "Restart with new resources",
    restore: "Restore a backup over",
    connect: "Reinstall",
    // The OS ops stop a sandbox only when they reboot, which takes every sandbox on the machine with it.
    "os-update": "Update and reboot the machine running",
    "os-rollback": "Revert and reboot the machine running",
    "os-reboot": "Reboot the machine running",
    "os-shutdown": "Shut down the machine running",
    "os-channel": "Switch images and reboot the machine running",
} as const satisfies Record<SandboxPowerOp, string>;

/** One command that manages a sandbox container, and what it aims at. */
export interface SandboxPowerCommand {
    /** `ic` for `ic sandbox` and `ic os`, `os` for the OS's own tool under `ic os`. */
    readonly via: "ic" | "docker" | "os";
    readonly op: SandboxPowerOp;
    /** Whether it ends the turns of a sandbox that is running; false for a start, a download, a resource ask saved for later. */
    readonly stops: boolean;
    /** The slugs (`ic`) or container names (`docker`) it names, as written; an expansion (`$x`, `$(…)`, `*`) stays as typed. */
    readonly targets: readonly string[];
    /** Names none: `ic sandbox restart` alone (the only sandbox the device runs), `remove --all`, `docker stop` fed from a pipe, and every OS op, which is the whole machine's. */
    readonly unnamed: boolean;
    /** The fragment, so a card can point at it. */
    readonly span: CommandSpan;
    /** Whether a shell would run it, as against a quoted argument of echo or a comment. */
    readonly live: boolean;
}

// `ic sandbox <verb>`: the program may be a full path, `ic.exe`, or quoted (`& 'C:\…\ic.exe' sandbox restart work`).
const IC_INVOCATION = /(?<![\w.$-])ic(?:\.exe)?["']?\s+sandbox\s+([a-z][a-z-]*)(?![\w-])/gi;
// `docker stop`, `docker container rm`, podman alike. A global option between the program and the verb
// (`docker -H host stop x`) is not read: the verb then follows an option, and the command is left unrecognised.
const DOCKER_INVOCATION = /(?<![\w.$-])(?:docker|podman)(?:\.exe)?["']?\s+(?:container\s+)?(stop|restart|rm|remove|kill)(?![\w-])/gi;
// `ic os <verb>` and the system's own `os <verb>`, the machine's OS. Only the verbs that change what it boots; `status`, `health`,
// `record` and `pair` read or set up and are left alone, as is a `--check` that only asks for the newest.
const IC_OS_INVOCATION = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+([a-z][a-z-]*)(?![\w-])/gi;
const OS_INVOCATION = /(?<![\w.$-])(?<!\bic(?:\.exe)?["']?\s+)os["']?\s+([a-z][a-z-]*)(?![\w-])/gi;

const IC_VERBS = new Map<string, SandboxPowerOp>([
    ["start", "start"],
    ["stop", "stop"],
    ["restart", "restart"],
    ["sleep", "sleep"],
    ["remove", "remove"],
    ["rm", "remove"],
    ["update", "update"],
    ["prepare", "prepare"],
    ["rebuild", "rebuild"],
    ["apply", "apply"],
    ["rollback", "rollback"],
    ["dev", "dev"],
    ["reshape", "resize"],
    ["shape", "resize"],
    ["backup-restore", "restore"],
    ["connect", "connect"],
]);

const DOCKER_VERBS = new Map<string, SandboxPowerOp>([
    ["stop", "stop"],
    ["kill", "stop"],
    ["restart", "restart"],
    ["rm", "remove"],
    ["remove", "remove"],
]);

const IC_OS_VERBS = new Map<string, SandboxPowerOp>([
    ["update", "os-update"],
    ["rollback", "os-rollback"],
    ["reboot", "os-reboot"],
    ["shutdown", "os-shutdown"],
    ["channel", "os-channel"],
]);

// The system's own words for the same (_hosts/os/base/control/client.blood), which leave no sandbox its resume ask.
const OS_VERBS = new Map<string, SandboxPowerOp>([
    ["stage", "os-update"],
    ["back", "os-rollback"],
    ["restart", "os-reboot"],
    ["off", "os-shutdown"],
]);

// The flags of each program that take their value as the next word, so the value is not read as a slug.
const IC_VALUE_FLAGS: ReadonlySet<string> = new Set([
    "--channel",
    "--to",
    "--set",
    "--when",
    "--memory",
    "--cpus",
    "--privileged",
    "--gpus",
    "--idle",
    "--source",
    "--code",
    "--snapshot",
    "--into",
    "--confirm",
    "--accept",
    "--tail",
]);
const DOCKER_VALUE_FLAGS: ReadonlySet<string> = new Set(["-t", "--time", "-s", "--signal"]);
const OS_VALUE_FLAGS: ReadonlySet<string> = new Set(["--wait", "--transport", "--target-imgref"]);

// The simple command that starts the text: up to the first `|`, `;`, `&` or newline outside quotes. A `&` right after
// `>` or `<` is a redirection (`2>&1`), which ends nothing.
const SIMPLE_COMMAND = /^(?:[^|;&\n\r"']|(?<=[<>])&|"[^"]*"?|'[^']*'?)*/;
// One word, quoted pieces included. Backslashes stay as written: they are Windows path separators as often as escapes,
// and a slug has neither.
const WORD = /(?:[^\s"']|"[^"]*"?|'[^']*'?)+/g;
const REDIRECTION = /^\d*(?:>>?|<)/;
const BARE_REDIRECTION = /^\d*(?:>>?|<)$/;

const wordsOf = (text: string): string[] => [...(SIMPLE_COMMAND.exec(text)?.[0] ?? "").matchAll(WORD)].map((word) => word[0].replace(/["']/g, ""));

// A redirection (`2>&1`, `> log`, `>>out`) is not an operand; a bare `>` takes the word after it with it.
const withoutRedirections = (words: readonly string[]): string[] => {
    const kept: string[] = [];
    let skipNext = false;
    for (const word of words) {
        if (skipNext) {
            skipNext = false;
        } else if (BARE_REDIRECTION.test(word)) {
            skipNext = true;
        } else if (!REDIRECTION.test(word)) {
            kept.push(word);
        }
    }
    return kept;
};

interface Operands {
    readonly positionals: readonly string[];
    /** Flags as written, `--flag=value` split: name → value (undefined for a switch). */
    readonly flags: ReadonlyMap<string, string | undefined>;
}

const operandsOf = (words: readonly string[], valueFlags: ReadonlySet<string>): Operands => {
    const positionals: string[] = [];
    const flags = new Map<string, string | undefined>();
    const list = withoutRedirections(words);
    for (const [index, word] of list.entries()) {
        const equals = word.indexOf("=");
        if (!word.startsWith("-") || word === "-") {
            // The word after a flag that takes a value is that value, not an operand.
            if (!valueFlags.has(list[index - 1] ?? "")) {
                positionals.push(word);
            }
        } else if (word.startsWith("--") && equals !== -1) {
            flags.set(word.slice(0, equals), word.slice(equals + 1));
        } else {
            flags.set(word, valueFlags.has(word) ? list[index + 1] : undefined);
        }
    }
    return { positionals, flags };
};

interface Aim {
    readonly stops: boolean;
    readonly targets: readonly string[];
    readonly all: boolean;
}

// What `ic sandbox <op>` with these operands does to a running sandbox, and which sandboxes it aims at. The verbs that
// restart nothing say so: a start, a download, an environment applied live, a resource ask saved for the next restart, a
// backup restored to a folder.
const icAim = (op: SandboxPowerOp, { positionals, flags }: Operands): Aim => {
    const all = flags.has("--all") || flags.has("-a");
    if (op === "start" || op === "prepare" || op === "apply") {
        return { stops: false, targets: positionals, all };
    }
    if (op === "resize") {
        // `reshape --later` and `--forget` save an ask and restart nothing; `shape` restarts only with `--when now`.
        const when = flags.get("--when");
        const saves = flags.has("--later") || flags.has("--forget") || (when !== undefined && when !== "now");
        return { stops: !saves, targets: positionals, all };
    }
    if (op === "restore") {
        // A backup restored into a folder touches no sandbox; `--into <slug>` stops that one to write its volumes.
        const into = flags.get("--into");
        return into === undefined ? { stops: false, targets: [], all: false } : { stops: true, targets: [into], all: false };
    }
    if (op === "connect") {
        return { stops: flags.has("--replace"), targets: [], all: false };
    }
    return { stops: true, targets: positionals, all };
};

// What an OS op does: undefined for a check that only asks for the newest, which manages nothing. A reboot stops every
// sandbox on the machine; the rest stage for the next boot unless told `--apply`. Each names the whole machine, so none
// names a target.
const osAim = (op: SandboxPowerOp, { flags }: Operands): Aim | undefined =>
    op === "os-update" && flags.has("--check")
        ? undefined
        : { stops: op === "os-reboot" || op === "os-shutdown" || flags.has("--apply"), targets: [], all: true };

const dockerAim = (_op: SandboxPowerOp, { positionals }: Operands): Aim => ({ stops: true, targets: positionals, all: false });

// One place a pattern matched, and what follows it on the line.
interface Mention {
    readonly verb: string;
    readonly rest: string;
    readonly span: CommandSpan;
    readonly live: boolean;
}

const mentionsOf = (command: string, pattern: RegExp, regions: readonly CommandSpan[]): Mention[] =>
    [...command.matchAll(pattern)].map((match) => {
        const span = { start: match.index, end: match.index + match[0].length };
        return { verb: (match[1] ?? "").toLowerCase(), rest: command.slice(span.end), span, live: isLive(span, regions) };
    });

const asWritten = <T extends { readonly span: CommandSpan }>(found: readonly T[]): T[] =>
    found.toSorted((left, right) => left.span.start - right.span.start);

// How each program spells the operations, and what one does with its operands.
interface PowerProgram {
    readonly via: SandboxPowerCommand["via"];
    readonly invocation: RegExp;
    readonly verbs: ReadonlyMap<string, SandboxPowerOp>;
    readonly valueFlags: ReadonlySet<string>;
    readonly aim: (op: SandboxPowerOp, operands: Operands) => Aim | undefined;
}

const POWER_PROGRAMS: readonly PowerProgram[] = [
    { via: "ic", invocation: IC_INVOCATION, verbs: IC_VERBS, valueFlags: IC_VALUE_FLAGS, aim: icAim },
    { via: "ic", invocation: IC_OS_INVOCATION, verbs: IC_OS_VERBS, valueFlags: OS_VALUE_FLAGS, aim: osAim },
    { via: "os", invocation: OS_INVOCATION, verbs: OS_VERBS, valueFlags: OS_VALUE_FLAGS, aim: osAim },
    { via: "docker", invocation: DOCKER_INVOCATION, verbs: DOCKER_VERBS, valueFlags: DOCKER_VALUE_FLAGS, aim: dockerAim },
];

/**
 * Every command in `command` that starts, stops or replaces a sandbox container, through `ic sandbox` or `docker`, or
 * changes what an Intentic OS machine boots, through `ic os` or `os`.
 * A scan for the programs by name, not a shell parse: it is meant to over-include, since a caller that mistakes
 * a mention for a command asks the owner once, and one that misses a command cuts a fleet's turns unasked.
 */
export const sandboxPowerCommands = (command: string): SandboxPowerCommand[] => {
    const regions = inertRegions(command);
    return asWritten(
        POWER_PROGRAMS.flatMap(({ via, invocation, verbs, valueFlags, aim: aimOf }) =>
            mentionsOf(command, invocation, regions).flatMap(({ verb, rest, span, live }): SandboxPowerCommand[] => {
                const op = verbs.get(verb);
                const aim = op === undefined ? undefined : aimOf(op, operandsOf(wordsOf(rest), valueFlags));
                return op === undefined || aim === undefined
                    ? []
                    : [{ via, op, stops: aim.stops, targets: aim.targets, unnamed: aim.targets.length === 0 || aim.all, span, live }];
            }),
        ),
    );
};

// No machine tool may ask for the disk's recovery key, through `ic os recovery` or the system's own `os recovery-key`,
// which puts it on the machine's screen, nor read the files the system keeps it in: the disk's own, the one for backups
// where the disk has none, and what the security chip opens the disk with (_hosts/os/base/disk/keys.blood). Checked at the
// same program, command and keyboard entry points as screen trust.
const RECOVERY = /(?<![\w.$-])os["']?\s+recovery(?:-key)?(?![\w-])|\/var\/lib\/os\/(?:recovery-key|backup-key|chip-secret)/gi;
export const touchesOsRecovery = (command: string): boolean => mentionsOf(command, RECOVERY, inertRegions(command)).some((hit) => hit.live);

// The PIN that opens Intentic OS's screen, and whether it has one, are its owner's: the verbs that ask for or change it, and the
// folder that holds it. When the screen rests is a setting like any other (`ic os power`), and `ic os lock status` stays readable.
const SCREEN_PIN = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+lock\s+(?:set-pin|off|skip|check)(?![\w-])|\/var\/lib\/intentic-os\/screen-lock(?![\w-])/gi;
export const touchesScreenPin = (command: string): boolean => mentionsOf(command, SCREEN_PIN, inertRegions(command)).some((hit) => hit.live);

// Who may sign in to Intentic OS over SSH, and who is in, is its owner's: the verbs that change it, and the folder that keeps
// it. The system asks at its own screen whatever a program says; this is the refusal that says so before anybody is asked.
const SSH_ACCESS = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+ssh\s+(?:on|off|add|remove|from|end)(?![\w-])|\/var\/lib\/os\/ssh(?![\w-])/gi;
export const touchesSshAccess = (command: string): boolean => mentionsOf(command, SSH_ACCESS, inertRegions(command)).some((hit) => hit.live);

// Whether the last minutes of Intentic OS's screen are kept is its owner's: the verbs that switch it and the program that keeps
// them, and its key beside the settings' file. `ic os past status` stays readable, and so does that file.
const SCREEN_HISTORY = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+past\s+(?:on|off|keep)(?![\w-])/gi;
const SETTINGS_FILE = /\/etc\/intentic\/os\.json(?![\w-])/gi;
export const touchesScreenHistory = (command: string): boolean => {
    const regions = inertRegions(command);
    const live = (what: RegExp): boolean => mentionsOf(command, what, regions).some((hit) => hit.live);
    return live(SCREEN_HISTORY) || (live(SETTINGS_FILE) && command.includes("screenHistory"));
};

/* TRUST ON INTENTIC OS'S SCREEN IS THE OWNER'S ALONE (2026-12-07). `ic os screen allow <slug> --trusted` lets a sandbox's
   windows act as the owner's own apps (the keyboard as they open, fullscreen, no amber frame), and the list it writes,
   /var/lib/intentic-os/screen-allowed.json, says the same to the screen service. No switch on a device's card covers
   either: the owner grants it in System settings, Sandbox windows, or at the machine's console, and the machine agent's
   doors refuse a command that would (its tools/shell.ts `assertNoScreenTrust`), as ic refuses the verb from a command marked
   as an agent's. A plain `allow` (the amber frame) and `deny` stay the shell's. Read like the rest of this file: by name,
   over-including, so a mention of the list that only reads it is refused too (`ic os screen status` reads it). */

/** One command that would trust a sandbox with the owner's screen: the verb, or the list it writes named by any program. */
export interface ScreenTrustCommand {
    readonly via: "ic" | "file";
    /** The slugs `ic os screen allow` names, as written; none for the list. */
    readonly targets: readonly string[];
    readonly span: CommandSpan;
    readonly live: boolean;
}

const IC_OS_SCREEN_ALLOW = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+screen\s+allow(?![\w-])/gi;
const SCREEN_GRANTS_FILE = /screen-allowed\.json/gi;
const NO_VALUE_FLAGS: ReadonlySet<string> = new Set();

// The verb, where its operands grant something, and the list it writes, by any program.
const ownerGrants = (command: string, verb: RegExp, listFile: RegExp, grants: (operands: Operands) => boolean): ScreenTrustCommand[] => {
    const regions = inertRegions(command);
    return asWritten([
        ...mentionsOf(command, verb, regions).flatMap(({ rest, span, live }): ScreenTrustCommand[] => {
            const operands = operandsOf(wordsOf(rest), NO_VALUE_FLAGS);
            return grants(operands) ? [{ via: "ic", targets: operands.positionals, span, live }] : [];
        }),
        ...mentionsOf(command, listFile, regions).map(({ span, live }): ScreenTrustCommand => ({ via: "file", targets: [], span, live })),
    ]);
};

/** Every command in `command` that would trust a sandbox with the owner's screen, live or not, in the order written. */
export const screenTrustCommands = (command: string): ScreenTrustCommand[] =>
    ownerGrants(command, IC_OS_SCREEN_ALLOW, SCREEN_GRANTS_FILE, ({ flags }) => flags.has("--trusted"));

/* A SANDBOX'S REACH INTO THIS COMPUTER'S HARDWARE IS THE OWNER'S TO GRANT (2026-12-07). `ic os devices allow <slug>
   --controllers` lets a sandbox read the game controllers plugged in here, `--kvm` lets it run virtual machines on
   /dev/kvm, and the list both write, /var/lib/intentic-os/devices-allowed.json, says the same to whatever hands the
   devices over. Every `allow` grants a power, whichever flags it carries, so the verb is the owner's whole: in System
   settings, Sandbox windows (its "Game controllers" and "Run virtual machines" switches), or at the machine's console. The
   machine agent's doors refuse it with every switch on (tools/shell.ts `assertNoDeviceGrant`), as ic refuses it from a
   command marked as an agent's. `deny` and `status` stay the shell's. Read as the screen's trust is: by name,
   over-including, so a mention of the list that only reads it is refused too. */

/** One command that would grant a sandbox this computer's controllers, KVM, microphone or camera, read as `ScreenTrustCommand` is. */
export type DeviceGrantCommand = ScreenTrustCommand;

const IC_OS_DEVICES_ALLOW = /(?<![\w.$-])ic(?:\.exe)?["']?\s+os\s+devices\s+allow(?![\w-])/gi;
const DEVICE_GRANTS_FILE = /devices-allowed\.json/gi;

/** Every command in `command` that would grant a sandbox this computer's controllers, KVM, microphone or camera, live or not, in the order written. */
export const deviceGrantCommands = (command: string): DeviceGrantCommand[] =>
    ownerGrants(command, IC_OS_DEVICES_ALLOW, DEVICE_GRANTS_FILE, () => true);

// A word whose value exists only when the shell runs it: `$(docker ps -q)`, `$NAME`, `*`, PowerShell's `(…)` and `%X%`.
const isExpansion = (word: string): boolean => /[$`*?%]|^\(/.test(word);

/** The sandbox a caller means to protect: its slug, and the container name docker knows it by. */
export interface OwnSandbox {
    readonly slug: string;
    readonly container: string;
}

/**
 * Whether `hit` may stop `own`. Deliberately generous: it names it, names none (the device's only sandbox, `--all`, a
 * pipe), or names something that is only worked out when the command runs. A target spelled as the bare slug counts for
 * `docker` too, which knows the container by a longer name.
 */
export const mayReachSandbox = (hit: SandboxPowerCommand, own: OwnSandbox): boolean =>
    hit.unnamed || hit.targets.some((target) => target === own.slug || target === own.container || isExpansion(target));

/**
 * Whether `hit` manages a sandbox that a device's "Manage sandboxes" switch covers, whichever sandbox it is: any
 * `ic sandbox` or `ic os` verb here and any of the system's own `os` (the OS is every sandbox's ground), and a `docker` verb aimed at a
 * container whose name starts with `containerPrefix` (a sandbox's own, or its tunnel's). A docker target worked out at
 * run time is not read: the device cannot know what it will be.
 */
export const managesSandbox = (hit: SandboxPowerCommand, containerPrefix: string): boolean =>
    hit.via !== "docker" || hit.targets.some((target) => target.startsWith(containerPrefix));

/** Whether `hit` acts on the machine's OS (`ic os`, `os`) rather than on one sandbox. */
export const isOsPower = (hit: Pick<SandboxPowerCommand, "op">): boolean => hit.op.startsWith("os-");
