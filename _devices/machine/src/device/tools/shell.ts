import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homeDir } from "@intentic/local-agent";
import { COMMAND_CLASS_LABELS, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import { DEVICE_TOOLS } from "@intentic/sandbox-contract/policy/devices/device-tools";
import type { CommandClass } from "@intentic/sandbox-contract/schemas/command-admission";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { hardRuleClasses } from "@intentic/sandbox-contract/policy/safety-policy";
import {
    deviceGrantCommands,
    isOsPower,
    managesSandbox,
    type SandboxPowerCommand,
    sandboxPowerCommands,
    screenTrustCommands,
    touchesOsRecovery,
    touchesScreenHistory,
    touchesScreenPin,
    touchesSshAccess,
} from "@intentic/sandbox-contract/policy/sandbox-power";
import { SANDBOX_CONTAINER_PREFIX } from "@intentic/sandbox-run";
import { type CollectedOutput, runBounded, stopProcessTree } from "@intentic/base/process";
import { assertPath, assertScope, rootsOf, ScopeError } from "../policy.js";
import { crossEnv, crossInterpreter, type Interpreter, POWERSHELL_FLAGS, targetOf } from "../../environments/crossing.js";
import { thisSide } from "../../environments/wsl.js";
import { forgetCommand, recordCommand } from "./command-ledger.js";
import { ADMIN_NOT_CROSSING, ADMIN_NOT_WINDOWS, type AdminRunSeams, adminInvocation, adminRunVerdict, realAdminRunSeams } from "./admin/admin-run.js";

// Running a command on somebody's device. The shell isn't negotiable per call: Windows gets PowerShell,
// everything else gets the login shell (so PATH, nvm/asdf/mise shims and aliases work), and `describe` reports
// which. `in` crosses to the other environment of the same PC, a WSL distro from Windows or Windows from a
// distro, as argv rather than a quoted string. Every command has a deadline, since nothing on the other end can
// answer a prompt. What the command would DO is checked too, not just whether shell is granted: the classifier
// below reads the same table the sandbox does (sandbox-contract/command-classes.ts), here beside the scopes.

// Long enough for an install or a test run, short of the hub's 15-minute ceiling; the agent can ask for more,
// up to the hard cap. Exported so the MCP tool's schema is built from these two numbers, which are the contract's
// (policy/devices/device-tools.ts): the daemon sizes the bridge's wait on each call from the same row.
export const DEFAULT_TIMEOUT_MS = DEVICE_TOOLS.run_command.deadline.defaultMs;
export const MAX_TIMEOUT_MS = DEVICE_TOOLS.run_command.deadline.maxMs;
// Characters kept per stream, half from the start and half from the end: the head says what the command did, the
// tail says how it ended, and the megabyte of progress bars between them is counted rather than kept.
const MAX_OUTPUT = 100_000;

export const shellFor = (
    platform: NodeJS.Platform,
): { readonly command: string; readonly args: (script: string) => string[]; readonly label: string } => {
    if (platform === "win32") {
        // PowerShell 7 when installed (what the skill pack is written for), else Windows PowerShell 5.1, which every
        // Windows has.
        const pwsh = ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe"].find((path) =>
            existsSync(path),
        );
        const command = pwsh ?? "powershell.exe";
        return {
            command,
            args: (script) => [...POWERSHELL_FLAGS, script],
            label: pwsh === undefined ? "Windows PowerShell 5.1" : "PowerShell 7",
        };
    }
    const shell = process.env["SHELL"] ?? "/bin/sh";
    return { command: shell, args: (script) => ["-lc", script], label: shell };
};

// Every process the agent starts here (run_command's command, app_start's program) carries INTENTIC_AGENT_COMMAND=1, so
// the keyring can write in its record that an agent's command was the one asking (askpass, its pipe), and say so in the
// prompt; on Intentic OS, `ic os screen allow --trusted` refuses a marked command too. A hint and nothing more, never a
// boundary: the command can unset it, and a program the person started can set it. What keeps the agent from a value is
// the keyring's own rules (a grant, a person's yes).
const AGENT_COMMAND_ENV = "INTENTIC_AGENT_COMMAND";

export const markedAsAgentCommand = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, [AGENT_COMMAND_ENV]: "1" });

export interface CommandResult {
    readonly exitCode: number | null;
    readonly stdout: CollectedOutput;
    readonly stderr: CollectedOutput;
    readonly timedOut: boolean;
    // Something the command started still held its output after it exited, and the call returned without waiting.
    readonly lingering: boolean;
}

// Every command running right now. The agent's supervisor no longer takes them down with it (KillMode=process, so an
// ic mid-swap outlives a restart), so a stopping agent ends them itself: nobody is left to read their answer, and their
// deadline dies with it. One the agent dies under is ended by the next agent instead (command-ledger.ts).
const inFlight = new Set<ChildProcess>();

export const stopRunningCommands = async (): Promise<void> => {
    await Promise.all([...inFlight].map(async (child) => await stopProcessTree(child)));
};

// The command's process as it spawns, and its entry in the ledger: a holder rather than two `let`s, which the compiler
// would read as still unset once the run is over.
interface Spawned {
    child?: ChildProcess;
    recorded?: Promise<void>;
}

// Resolves once the command has exited and its output is in, not when the last process holding its pipes lets go:
// a server it started in the background would otherwise hold the call until the device call's own deadline. The
// runner gives it a process group of its own, which the deadline ends whole, and no stdin, so anything that asks a
// question reads EOF and fails fast instead of waiting out the timeout. No shell:true: the argv is already an
// interpreter invocation, and a second shell parsing it would mean two layers of quoting rules.
const execute = async (interpreter: Interpreter, timeout: number): Promise<CommandResult> => {
    const spawned: Spawned = {};
    const result = await runBounded(interpreter.command, interpreter.args, {
        cwd: interpreter.cwd,
        env: interpreter.env,
        timeoutMs: timeout,
        maxOutput: MAX_OUTPUT,
        onSpawn: (child) => {
            spawned.child = child;
            inFlight.add(child);
            // Written down before it can be crossed off: a command that ends at once must not leave its entry behind.
            if (child.pid !== undefined && process.platform !== "win32") {
                spawned.recorded = recordCommand(child.pid);
            }
        },
    });
    const { child, recorded = Promise.resolve() } = spawned;
    if (child !== undefined) {
        inFlight.delete(child);
        const pid = child.pid;
        if (pid !== undefined) {
            void recorded.then(async () => await forgetCommand(pid));
        }
    }
    // A command that could not start at all (a missing interpreter) is the call's failure, as it always was.
    if (result.spawnError !== undefined) {
        throw result.spawnError;
    }
    return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut, lingering: result.lingering };
};

// The classes that need `destructive` on top of `shell`: each spends something this machine cannot get back
// (untracked files, a whole disk, a named container volume that on somebody's own computer IS the database). The
// contract's hard rule for a device is that set, so the Safety page's panel and this gate cannot disagree. The rest of
// the catalog is deliberately not gated here.
const GATED_CLASSES: ReadonlySet<CommandClass> = hardRuleClasses("device");

// The refusal a destructive command earns, naming what the classifier saw so the user can judge the ask.
const destructiveRefusal = (classes: readonly CommandClass[]): string =>
    `Refused: this command would ${classes.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]).join(" and ")} on this device, ` +
    `and "Run destructive commands" is switched off for it. Turn it on in its capability card to allow this, ` +
    `or run a command that does not delete.`;

// Which gated classes this command falls in, empty for ordinary work. Read at the `device` locus: `~`, `C:` and
// `/Users` are roots here, and `/usr` is the operating system rather than a layer of an image. Only where the
// fragment would run: `match.live` is false when it sits in a comment, or in a heredoc or an echo's quotes no shell reads.
export const destructiveClasses = (command: string): CommandClass[] =>
    matchCommand(command, { locus: "device" })
        .filter((match) => match.live && GATED_CLASSES.has(match.commandClass))
        .map((match) => match.commandClass);

// A SHELL COMMAND THAT MANAGES A SANDBOX ANSWERS TO THE SAME SWITCH AS THE TOOLS THAT DO (2026-10-12). `manage_sandbox`,
// `swap_sandbox`, `reshape_sandbox` and `remove_sandbox` each refuse without "Manage sandboxes on this device", but
// `run_command ic sandbox restart work` reached the same `ic` through the shell and asked nothing of it. Every door that
// carries a program (run_command, app_start, open, typed text) now reads its command line here. Which sandbox it names
// is not asked: this machine does not know which one the caller runs in, and the switch is for all of them. Only where a
// shell would run it, so a sentence that quotes the command is not refused.

/** The commands in `commandLine` that manage a sandbox, whichever sandbox, that a shell would run. */
const sandboxPowerIn = (commandLine: string): SandboxPowerCommand[] =>
    sandboxPowerCommands(commandLine).filter((hit) => hit.live && managesSandbox(hit, SANDBOX_CONTAINER_PREFIX));

// What the refusal says the command asks for, in `ic sandbox`'s own verbs.
const doingOf = (hits: readonly SandboxPowerCommand[]): string => [...new Set(hits.map((hit) => hit.op))].join(", ");

// What it would manage: a sandbox, or (on Intentic OS, through `ic os` or its own `os`) the OS every sandbox here runs on.
const subjectOf = (hits: readonly SandboxPowerCommand[]): string =>
    hits.some((hit) => !isOsPower(hit)) ? "a sandbox on this device" : "this device's OS, and with it every sandbox on it,";

/**
 * Throws the refusal unless "Manage sandboxes on this device" is on, for a command that restarts, stops, updates,
 * removes or otherwise manages a sandbox on this device, or changes what its OS boots (Intentic OS: `ic os`, `os`).
 * `how` is how the command reached here, for the sentence.
 */
export const assertNoSandboxPower = (commandLine: string, scopes: DeviceScopes, how: "command" | "typed" = "command"): void => {
    if (touchesOsRecovery(commandLine)) {
        throw new ScopeError("Disk recovery keys are only available at the machine. An agent cannot display them.");
    }
    if (touchesScreenPin(commandLine)) {
        throw new ScopeError(
            "The PIN of this device's screen is its owner's, who sets, changes and removes it in System settings, Lock, at the machine. No agent can. `ic os lock status --json` says whether there is one.",
        );
    }
    if (touchesSshAccess(commandLine)) {
        throw new ScopeError(
            "Who may sign in to this device over SSH is its owner's to say, in System settings, System, or with `ic os ssh` typed at the machine. No agent can. `ic os ssh status --json` says how it stands.",
        );
    }
    if (touchesScreenHistory(commandLine)) {
        throw new ScopeError(
            "Whether the last five minutes of this device's screen are kept is its owner's to say, in System settings, Lock and privacy, or with `ic os past` typed at the machine. No agent can. `ic os past status --json` says whether they are.",
        );
    }
    const hits = sandboxPowerIn(commandLine);
    if (hits.length === 0 || scopes.sandboxes === "on") {
        return;
    }
    throw new ScopeError(
        `Refused: ${how === "typed" ? "typed into a terminal, this" : "this command"} would manage ${subjectOf(hits)} (${doingOf(hits)}), and "Manage sandboxes on this device" is switched off for it. ` +
            `That switch decides whether anything may stop, restart, update or remove a sandbox here, or update, roll back or reboot this device's OS, however it is spelled: the device's own tools, \`ic sandbox …\`, \`ic os …\`, \`os …\`, or \`docker\`. ` +
            `Turn it on in its capability card to allow this.`,
    );
};

// TRUST ON INTENTIC OS'S SCREEN IS THE OWNER'S, AND NO SWITCH HANDS IT TO AN AGENT (2026-12-07). A sandbox the owner trusts
// draws windows that act as their own apps (the keyboard as they open, fullscreen, no amber frame): `ic os screen allow
// <slug> --trusted`, or the list it writes. The owner says yes in System settings, Sandbox windows, or at the machine's
// console; an agent with every switch on still cannot, by any door that carries a command (run_command, app_start, open, typed
// text), and ic refuses the verb from a command marked as an agent's. Not a boundary against a command that hides what
// it does (the shell switch reaches what this machine's user can, Docker included): the refusal an agent that means
// well needs, saying where the owner does it.

/** Throws the refusal for a command that would trust a sandbox with the owner's screen, whatever the switches. */
export const assertNoScreenTrust = (commandLine: string, how: "command" | "typed" = "command"): void => {
    if (!screenTrustCommands(commandLine).some((hit) => hit.live)) {
        return;
    }
    throw new ScopeError(
        `Refused: ${how === "typed" ? "typed into a terminal, this" : "this command"} would let a sandbox's windows act as the owner's own apps on this computer's screen (open ready to type into, fill the screen, no amber frame), or change the list that says which may. ` +
            `Only the owner grants that, in System settings, Sandbox windows, on this machine's own screen, and no switch on this device's card lets an agent do it. ` +
            `Ask the owner to turn it on there themselves. \`ic os screen status --json\` reads which sandboxes may show windows; \`ic os screen allow <slug>\` (in the amber frame) and \`deny\` stay yours to run.`,
    );
};

// A SANDBOX'S REACH INTO THIS COMPUTER'S HARDWARE IS THE OWNER'S TOO (2026-12-07). `ic os devices allow <slug>
// --controllers|--kvm` hands a sandbox the game controllers plugged in here or /dev/kvm to run virtual machines on, and
// the list it writes says the same. Every `allow` grants, whatever its flags; the owner says yes in System
// settings, Sandbox windows, or at the machine's console, and the same doors refuse it as refuse the screen's trust, with every switch on.

/** Throws the refusal for a command that would grant a sandbox this computer's controllers, KVM, microphone or camera, whatever the switches. */
export const assertNoDeviceGrant = (commandLine: string, how: "command" | "typed" = "command"): void => {
    if (!deviceGrantCommands(commandLine).some((hit) => hit.live)) {
        return;
    }
    throw new ScopeError(
        `Refused: ${how === "typed" ? "typed into a terminal, this" : "this command"} would let a sandbox read the game controllers plugged into this computer, run virtual machines on it, or hear and see whoever is at it, or change the list that says which may. ` +
            `Only the owner grants that, in System settings, Sandbox windows, on this machine's own screen, or for the microphone and the camera when it asks them, and no switch on this device's card lets an agent do it. ` +
            `Ask the owner to turn it on there themselves. \`ic os devices status --json\` reads which sandboxes have them; \`ic os devices deny <slug>\` stays yours to run.`,
    );
};

/**
 * Throws the refusal for a command line these switches do not allow, for every door that runs one (run_command, app_start,
 * open), before anything is started.
 */
export const assertCommandAllowed = (commandLine: string, scopes: DeviceScopes): void => {
    const destructive = destructiveClasses(commandLine);
    if (destructive.length > 0 && scopes.destructive !== "on") {
        throw new ScopeError(destructiveRefusal(destructive));
    }
    // `ic sandbox restart …` and `docker stop <a sandbox>` are the sandbox tools by another door, and answer to their switch.
    assertNoSandboxPower(commandLine, scopes);
    assertNoScreenTrust(commandLine);
    assertNoDeviceGrant(commandLine);
};

// This environment's own interpreter. The working directory is inside the roots like any other path: a command is a
// file operation with extra steps.
const nativeInterpreter = async (script: string, cwd: string | undefined, scopes: DeviceScopes): Promise<Interpreter> => {
    const shell = shellFor(process.platform);
    return {
        command: shell.command,
        args: shell.args(script),
        cwd: cwd === undefined ? (rootsOf(scopes)[0] ?? homeDir()) : await assertPath(cwd, scopes, "run a command in"),
        env: process.env,
    };
};

// Run as administrator through remoted's Windows service (admin/admin-run.ts): the same PowerShell invocation, started by the
// service's SYSTEM helper with the signed-in person's administrator token. Its own environment is that person's, fresh,
// as Windows' "Run as administrator" gives it, so the agent-command mark does not cross.
const executeAsAdministrator = async (
    native: Interpreter,
    run: { readonly script: string; readonly grant: string | undefined },
    timeout: number,
    seams: AdminRunSeams,
): Promise<CommandResult> => {
    const shell = shellFor("win32");
    const invocation = await adminInvocation(seams, { command: shell.command, args: shell.args(run.script) }, native.cwd ?? homeDir(), run.grant);
    const result = await execute({ command: invocation.command, args: invocation.args, cwd: native.cwd, env: native.env }, timeout);
    const status = await seams.readStatus(invocation.status);
    const failed = adminRunVerdict(status, { timedOut: result.timedOut, exitCode: result.exitCode, stderr: result.stderr.text });
    if (failed !== undefined) {
        throw new Error(failed);
    }
    return status?.ran === true ? { ...result, exitCode: status.exitCode } : result;
};

export const runCommand = async (
    input: {
        readonly command: string;
        readonly cwd?: string;
        readonly timeoutMs?: number;
        readonly in?: string;
        readonly admin?: boolean;
        // The sandbox's signed yes to an admin run, which the service checks (admin/admin-run.ts).
        readonly grant?: string | undefined;
    },
    scopes: DeviceScopes,
    admin: { readonly platform: NodeJS.Platform; readonly seams: () => AdminRunSeams } = {
        platform: process.platform,
        // allow(terminal-output): a line of the resident agent's own log (a remoted being fetched), which its supervisor captures from stderr
        seams: () => realAdminRunSeams((message) => process.stderr.write(`admin-run: ${message}\n`)),
    },
): Promise<CommandResult> => {
    assertScope(scopes, "shell");
    // Read before the cwd is resolved, so a destructive command aimed outside the roots is refused for what it does
    // rather than for where it would have started.
    assertCommandAllowed(input.command, scopes);
    const target = targetOf(input.in);
    if (input.admin === true) {
        if (admin.platform !== "win32") {
            throw new ScopeError(ADMIN_NOT_WINDOWS);
        }
        if (target.kind !== "native") {
            throw new ScopeError(ADMIN_NOT_CROSSING);
        }
        assertScope(scopes, "admin");
        const native = await nativeInterpreter(input.command, input.cwd, scopes);
        const run = { script: input.command, grant: input.grant };
        return await executeAsAdministrator(native, run, Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS), admin.seams());
    }
    const interpreter =
        target.kind === "native"
            ? await nativeInterpreter(input.command, input.cwd, scopes)
            : crossInterpreter(target, input.command, input.cwd, await thisSide(), existsSync);
    // The mark crosses into a distro, or out of one, only by WSLENV.
    const env =
        target.kind === "native"
            ? markedAsAgentCommand(interpreter.env)
            : crossEnv({ [AGENT_COMMAND_ENV]: "1" }, target.kind === "wsl" ? "u" : "w", interpreter.env);
    return await execute({ ...interpreter, env }, Math.min(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS));
};

const cutFrom = (result: CommandResult): string => {
    const cuts = [
        { name: "stdout", dropped: result.stdout.dropped },
        { name: "stderr", dropped: result.stderr.dropped },
    ].filter((stream) => stream.dropped > 0);
    return cuts.length === 0
        ? ""
        : ` Too long to return whole: ${cuts.map((stream) => `${stream.dropped} characters from the middle of ${stream.name}`).join(" and ")} are left out, where it says so.`;
};

// The exit code is stated in words as well as in the number: on Windows a native program's failure does not
// stop the script, so the code is often the only evidence anything went wrong.
export const describeResult = (result: CommandResult, timeoutMs: number): string =>
    [
        result.timedOut
            ? `The command was stopped after ${Math.round(timeoutMs / 1000)}s, and everything it started with it. It either takes longer than that, or it is waiting for input that nobody can type: there is no terminal on this end.`
            : `Exit code ${result.exitCode ?? "unknown"}${result.exitCode === 0 ? " (success)" : " (failed)"}.`,
        cutFrom(result),
        result.lingering
            ? " It left something running in the background, and what that prints from now on is not collected: start background work with its output redirected to a file (`> out.log 2>&1`), or it may fail on its next write to a pipe nobody reads."
            : "",
        result.stdout.text.trim() === "" ? "" : `\n--- stdout ---\n${result.stdout.text.trimEnd()}`,
        result.stderr.text.trim() === "" ? "" : `\n--- stderr ---\n${result.stderr.text.trimEnd()}`,
    ]
        .filter((part) => part !== "")
        .join("");
