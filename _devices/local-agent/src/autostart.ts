import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { runBoundedSync, runBoundedSyncBytes, type SyncProcessResult } from "@intentic/base/process";
import { ensureLogFolder, LOG_ROTATE_BYTES } from "./detached.js";
import { type CliLauncher, quotedCommandLine, stubCommand, WINDOWS_LAUNCH_STUB, windowsLaunchStub } from "./launcher.js";
import type { Log } from "./home.js";
import { enableLinger, lingerOn } from "./linger.js";
import { ensureUserManager, systemdBooted, systemdUserAvailable } from "./user-manager.js";

// Login autostart per OS, every mechanism supervising what it starts and none needing elevation or a password: a
// per-user logon task through the launcher stub on Windows (the Run key as fallback), a systemd user unit on Linux
// (an XDG entry where there is no user manager), a LaunchAgent on macOS.

export interface LaunchAgentSpec {
    // Reverse-DNS id: what launchctl bootout/bootstrap address it by.
    readonly label: string;
}

export interface AutostartSpec {
    // The agent's slug: XDG file's base name and the systemd unit's name; not the launchd label (reverse-DNS).
    readonly id: string;
    // The log every mechanism writes to; matches what the agent's own status and docs name, not the journal.
    readonly logPath: string;
    // The value name under HKCU Run; must match what unregister deletes, or uninstall leaves it resurrecting.
    readonly windowsRunValue: string;
    // What the desktop session shows for the entry.
    readonly desktopName: string;
    readonly desktopComment: string;
    // Absent: no macOS autostart for this agent, which then says so rather than writing a file nothing reads.
    readonly launchAgent?: LaunchAgentSpec;
    // foreground: args for mechanisms that supervise the agent. detached: Windows fallback, spawns and exits.
    readonly detachedArgs: readonly string[];
    readonly foregroundArgs: readonly string[];
    // The foreground args of a start nobody is signed in for (Windows' boot task, `beforeSignIn` below). Absent: this
    // agent has no such start, and the task is never offered.
    readonly beforeSignInArgs?: readonly string[];
    // What the user is told when registration fails; agent-specific, since what's lost and how to retry differs.
    readonly failureNote: (reason: string) => string;
    // How Windows schedules its logon task's process. Below normal (Task Scheduler's 7) by default, for background work
    // that may wait on a busy computer. `normal` is for an agent a person waits on (Passwords' prompts and answers), which
    // a computer busy with containers would otherwise starve until every caller's deadline passed.
    readonly windowsPriority?: "normal" | "below-normal";
}

const WINDOWS_RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const linuxDesktopPath = (spec: AutostartSpec): string => join(homedir(), ".config", "autostart", `${spec.id}.desktop`);
const macPlistPath = (agent: LaunchAgentSpec): string => join(homedir(), "Library", "LaunchAgents", `${agent.label}.plist`);

const systemdUnitName = (spec: AutostartSpec): string => `${spec.id}.service`;
const systemdUnitPath = (spec: AutostartSpec): string => join(homedir(), ".config", "systemd", "user", systemdUnitName(spec));

// Absolute path: PATH isn't trusted for a registry-editing tool, and a not-found spawn fails identically to a refusal.
const regExe = (): string => join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "reg.exe");

const reason = (error: unknown): string => errorMessage(error);

// What one registration tool (reg, schtasks, systemctl, loginctl, launchctl) may take. Each is a local call that answers
// in well under a second; one waiting on a service manager that never replies would otherwise hold the agent's start,
// or the person's setup, with it. These run where nothing can await, so through the blocking runner, which ends the
// tool with anything it started at the deadline.
const TOOL_TIMEOUT_MS = 30_000;

const runTool = (command: string, args: readonly string[], output: "pipe" | "ignore" = "pipe"): SyncProcessResult =>
    runBoundedSync(command, args, { timeoutMs: TOOL_TIMEOUT_MS, output });

// Surfaces what the tool actually said instead of a generic exit-code guess. Checks both stdout and stderr (tools
// differ on which carries the message), and a spawn that never ran throws its own error.
const register = (command: string, args: readonly string[]): void => {
    const result = runTool(command, args);
    if (result.spawnError !== undefined) {
        throw result.spawnError;
    }
    if (result.timedOut) {
        throw new Error(`${basename(command)} did not answer within ${TOOL_TIMEOUT_MS / 1000} s`);
    }
    if (result.exitCode !== 0) {
        const said = `${result.stdout.text}${result.stderr.text}`.trim();
        throw new Error(said === "" ? `${basename(command)} exited ${result.exitCode}` : said);
    }
};

// `reg add .../f` overwrites the existing value. With a stub, wraps the foreground command through it (no visible
// window); without one, falls back to the detached command (a flashing console).
export const windowsRunAddArgs = (spec: AutostartSpec, launcher: CliLauncher, stub?: string): string[] =>
    windowsRunValueAddArgs(
        spec.windowsRunValue,
        quotedCommandLine(
            stub === undefined ? [...launcher, ...spec.detachedArgs] : stubCommand(stub, spec.logPath, [...launcher, ...spec.foregroundArgs]),
        ),
    );

export const windowsRunDeleteArgs = (spec: AutostartSpec): string[] => windowsRunValueDeleteArgs(spec.windowsRunValue);

// One per-user Run value. Exported because the sync agent also uses it to register Mutagen's daemon command here,
// avoiding the console flash Mutagen's own registration would cause.
export const windowsRunValueAddArgs = (name: string, commandLine: string): string[] => [
    "add",
    WINDOWS_RUN_KEY,
    "/v",
    name,
    "/t",
    "REG_SZ",
    "/d",
    commandLine,
    "/f",
];

export const windowsRunValueDeleteArgs = (name: string): string[] => ["delete", WINDOWS_RUN_KEY, "/v", name, "/f"];

/* ---- the supervised Windows shape: a per-user logon task ---- */

// A Run value starts the agent once at logon and nothing watches it afterwards, which is the whole of "it stopped
// running and nobody noticed". A per-user logon task is the same launch with a supervisor attached: Task Scheduler
// restarts a failed action, and a repeating trigger re-starts one that exited cleanly or was killed. It needs no
// password and no elevation because the principal is an InteractiveToken for the user registering it — the schtasks
// form that DOES need a password is `/sc ONLOGON /ru`, which is why this goes in as XML.

// How often the watchdog trigger starts the task. `IgnoreNew` makes a start while the agent is up a no-op, so this is
// the interval on noticing a dead agent, not on anything that happens to a healthy one.
const WINDOWS_WATCHDOG_MINUTES = 5;
// How many times Task Scheduler restarts a FAILED action before leaving it to the watchdog above.
const WINDOWS_RESTART_COUNT = 3;

const schtasksExe = (): string => join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "schtasks.exe");

// The account the task logs on for and runs as. A bare username is accepted, but a qualified one is what the Task
// Scheduler UI shows back and what survives a machine rename.
const windowsAccount = (): string => {
    const user = process.env["USERNAME"] ?? "";
    const domain = process.env["USERDOMAIN"] ?? "";
    return domain === "" || user === "" ? user : `${domain}\\${user}`;
};

// Paths and command lines land in XML text nodes, and a Windows path may legally hold `&`.
const XML_ESCAPE_CHARS = /[&<>"]/g;
const xmlText = (value: string): string =>
    value.replace(XML_ESCAPE_CHARS, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;"));

// The task, in the element order Windows itself writes when it exports one: Task Scheduler's parser is positional
// within <Settings>, so matching its own output is the only ordering that is not a guess. Schema 1.2, which is also a
// constraint on the CONTENT: `UseUnifiedSchedulingEngine` and `DisallowStartOnRemoteAppSession` are 1.4 nodes and a
// 1.2 task is refused outright for carrying them ("the task XML contains an unexpected node"). Both were the default
// anyway, so this stays at the version every supported Windows parses rather than bumping for two nodes it can lose.
export const windowsTaskXml = (spec: AutostartSpec, launcher: CliLauncher, stub: string, account: string): string =>
    taskXml(
        {
            name: spec.windowsRunValue,
            priority: TASK_PRIORITY[spec.windowsPriority ?? "below-normal"],
            description: spec.desktopComment,
            firstTrigger: `    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xmlText(account)}</UserId>
    </LogonTrigger>`,
            watchdogFrom: "2020-01-01T00:00:00",
            logonType: "InteractiveToken",
            command: [...launcher, ...spec.foregroundArgs],
            logPath: spec.logPath,
        },
        stub,
        account,
    );

// Task Scheduler's priority for each: 5 is a normal process (4 to 6 are), 7 below normal, its default.
const TASK_PRIORITY = { normal: 5, "below-normal": 7 } as const;

// What differs between the two tasks this file writes: when the first start comes, who it runs as, and what it runs.
interface SupervisorTask {
    readonly name: string;
    readonly priority: number;
    readonly description: string;
    // The trigger that starts it the first time: a sign-in, or the machine starting.
    readonly firstTrigger: string;
    // Where the five-minute watchdog's schedule is anchored, so two tasks on one machine need not fire together.
    readonly watchdogFrom: string;
    readonly logonType: "InteractiveToken" | "S4U";
    readonly command: readonly string[];
    readonly logPath: string;
}

const taskXml = (task: SupervisorTask, stub: string, account: string): string => {
    // `--wait` is what makes the task a supervisor rather than a launcher: a task counts as RUNNING only while its
    // action process does, which is what `IgnoreNew` swallows repetitions against and what a restart is measured from.
    const [program, ...args] = [stub, "--log", task.logPath, "--wait", "--", ...task.command];
    return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlText(task.description)}</Description>
    <URI>\\${xmlText(task.name)}</URI>
  </RegistrationInfo>
  <Triggers>
${task.firstTrigger}
    <TimeTrigger>
      <Repetition>
        <Interval>PT${WINDOWS_WATCHDOG_MINUTES}M</Interval>
        <StopAtDurationEnd>false</StopAtDurationEnd>
      </Repetition>
      <StartBoundary>${task.watchdogFrom}</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlText(account)}</UserId>
      <LogonType>${task.logonType}</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>${String(task.priority)}</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>${WINDOWS_RESTART_COUNT}</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlText(program ?? "")}</Command>
      <Arguments>${xmlText(quotedCommandLine(args))}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
};

export const windowsTaskCreateArgs = (spec: AutostartSpec, xmlPath: string): string[] => [
    "/create",
    "/tn",
    spec.windowsRunValue,
    "/xml",
    xmlPath,
    "/f",
];

export const windowsTaskDeleteArgs = (spec: AutostartSpec): string[] => ["/delete", "/tn", spec.windowsRunValue, "/f"];

// schtasks reads the file, so it has to be a file. UTF-16LE with a BOM, matching the declaration above: schtasks
// rejects a UTF-8 body under a UTF-16 declaration with an error that blames the task's values rather than its bytes.
const registerWindowsTask = async (spec: AutostartSpec, launcher: CliLauncher, stub: string, log: Log): Promise<void> => {
    const account = windowsAccount();
    if (account === "") {
        throw new Error("this session names no user (USERNAME is unset), so a per-user logon task has nobody to run as");
    }
    const xmlPath = join(await mkdtemp(join(tmpdir(), `${spec.id}-`)), "task.xml"); // a folder of its own, no name to plant
    try {
        await writeFile(xmlPath, Buffer.from(`\uFEFF${windowsTaskXml(spec, launcher, stub, account)}`, "utf16le"));
        register(schtasksExe(), windowsTaskCreateArgs(spec, xmlPath));
    } finally {
        await rm(dirname(xmlPath), { recursive: true, force: true });
    }
    // Both would start an agent at logon, and the second would find the pidfile held and leave. Tidier to have one.
    clearWindowsRunValue(spec.windowsRunValue);
    log(
        `registered the "${spec.windowsRunValue}" logon task: it starts at sign-in, restarts on failure, and is re-checked every ${WINDOWS_WATCHDOG_MINUTES} minutes.`,
    );
};

// Throws with what reg.exe actually said.
export const setWindowsRunValue = (name: string, commandLine: string): void => register(regExe(), windowsRunValueAddArgs(name, commandLine));

// `reg delete` exits non-zero when the value is already gone; ignored here for a repeat uninstall.
export const clearWindowsRunValue = (name: string): void => {
    runTool(regExe(), windowsRunValueDeleteArgs(name), "ignore");
};

export const windowsTaskQueryArgs = (spec: AutostartSpec): string[] => ["/query", "/tn", spec.windowsRunValue];
export const windowsTaskExportArgs = (spec: AutostartSpec): string[] => ["/query", "/tn", spec.windowsRunValue, "/xml"];
export const windowsTaskRunArgs = (spec: AutostartSpec): string[] => ["/run", "/tn", spec.windowsRunValue];

const quietly = (command: string, args: readonly string[]): boolean =>
    runTool(command, args, "ignore").exitCode === 0;

const windowsTaskExists = (spec: AutostartSpec): boolean => quietly(schtasksExe(), windowsTaskQueryArgs(spec));
const windowsRunValueExists = (spec: AutostartSpec): boolean => quietly(regExe(), ["query", WINDOWS_RUN_KEY, "/v", spec.windowsRunValue]);

/* WHAT A LOGON TASK HOLDS, against what this build writes (2026-10-05). The repair used to ask only whether the task
   EXISTS, and only at the agent's start: a task written by an older build (another restart policy, no `--wait`, so no
   supervision at all) or pointing at a moved install stayed that way for good. Now the task's action and the settings
   that make it a supervisor are compared, at start and in the agent's periodic upkeep, and a task that differs is
   written again. Unlike a systemd unit or a LaunchAgent, a task that launches another command is rewritten too: it is
   filed under this agent's own name, per user, so it can only be an older install of this agent's. */

// XML text as Task Scheduler escapes it, back to the characters. Pure.
const XML_ENTITY = /&(?:quot|apos|lt|gt|amp);/g;
const xmlUnescape = (value: string): string => {
    if (!value.includes("&")) {
        return value;
    }
    return value.replace(XML_ENTITY, (entity) => {
        switch (entity) {
            case "&quot;":
                return '"';
            case "&apos;":
                return "'";
            case "&lt;":
                return "<";
            case "&gt;":
                return ">";
            default:
                return "&";
        }
    });
};

// Raw inner text of the first `<tag>` element (attributes allowed) in `xml`, or undefined. Pure.
const elementRaw = (xml: string, open: string, close: string): string | undefined => {
    let pos = 0;
    while (true) {
        const start = xml.indexOf(open, pos);
        if (start === -1) {
            return undefined;
        }
        const afterName = start + open.length;
        if (afterName >= xml.length) {
            return undefined;
        }
        const next = xml.charCodeAt(afterName);
        let bodyStart: number;
        if (next === 0x3e) {
            bodyStart = afterName + 1;
        } else if (next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d || next === 0x0c || next === 0x0b) {
            const gt = xml.indexOf(">", afterName + 1);
            if (gt === -1) {
                return undefined;
            }
            bodyStart = gt + 1;
        } else {
            pos = afterName;
            continue;
        }
        const end = xml.indexOf(close, bodyStart);
        if (end === -1) {
            return undefined;
        }
        return xml.slice(bodyStart, end);
    }
};

// The text of the first `<tag>` element (attributes allowed) in `xml`, or undefined. Pure.
const elementText = (xml: string, open: string, close: string): string | undefined => {
    const found = elementRaw(xml, open, close);
    return found === undefined ? undefined : xmlUnescape(found.trim());
};

// Settings Windows leaves out of an export when they hold their default, so absent reads as that default.
const SETTING_DEFAULTS: Readonly<Record<string, string>> = {
    MultipleInstancesPolicy: "IgnoreNew",
    DisallowStartIfOnBatteries: "true",
    StopIfGoingOnBatteries: "true",
    StartWhenAvailable: "false",
    ExecutionTimeLimit: "PT72H",
    Enabled: "true",
    Priority: "7",
};
const NESTED_BLOCKS: readonly (readonly [open: string, close: string])[] = [
    ["<IdleSettings", "</IdleSettings>"],
    ["<RestartOnFailure", "</RestartOnFailure>"],
    ["<NetworkSettings", "</NetworkSettings>"],
    ["<MaintenanceSettings", "</MaintenanceSettings>"],
];

const isWordChar = (code: number): boolean =>
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || code === 0x5f;

const stripNestedBlocks = (settings: string): string => {
    let result = settings;
    for (const [open, close] of NESTED_BLOCKS) {
        let searchFrom = 0;
        while (true) {
            const start = result.indexOf(open, searchFrom);
            if (start === -1) {
                break;
            }
            const after = start + open.length;
            if (after < result.length && isWordChar(result.charCodeAt(after))) {
                searchFrom = after;
                continue;
            }
            const end = result.indexOf(close, after);
            if (end === -1) {
                break;
            }
            result = `${result.slice(0, start)}${result.slice(end + close.length)}`;
            searchFrom = start;
        }
    }
    return result;
};

const hasElement = (xml: string, open: string): boolean => {
    let pos = 0;
    while (true) {
        const start = xml.indexOf(open, pos);
        if (start === -1) {
            return false;
        }
        const after = start + open.length;
        if (after >= xml.length) {
            return false;
        }
        const next = xml.charCodeAt(after);
        if (next === 0x3e || next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d || next === 0x0c || next === 0x0b) {
            return true;
        }
        pos = after;
    }
};

export type WindowsTaskFacts = {
    readonly command: string;
    readonly arguments: string;
    readonly logon: string;
    readonly boot: string;
    readonly logonType: string;
    readonly repeat: string;
    readonly restart: string;
    readonly MultipleInstancesPolicy: string;
    readonly DisallowStartIfOnBatteries: string;
    readonly StopIfGoingOnBatteries: string;
    readonly StartWhenAvailable: string;
    readonly ExecutionTimeLimit: string;
    readonly Enabled: string;
    readonly Priority: string;
};

const WINDOWS_TASK_FACT_KEYS: readonly (keyof WindowsTaskFacts)[] = [
    "command",
    "arguments",
    "logon",
    "boot",
    "logonType",
    "repeat",
    "restart",
    "MultipleInstancesPolicy",
    "DisallowStartIfOnBatteries",
    "StopIfGoingOnBatteries",
    "StartWhenAvailable",
    "ExecutionTimeLimit",
    "Enabled",
    "Priority",
];

const settingFact = (scalars: string, open: string, close: string, fallback: string): string => (elementText(scalars, open, close) ?? fallback).toLowerCase();

// The facts of a task that decide what it starts and whether it supervises it, each by name. Pure, so the comparison is
// asserted on the XML this build writes and on what Windows exports.
export const windowsTaskFacts = (xml: string): WindowsTaskFacts => {
    const settings = elementRaw(xml, "<Settings", "</Settings>") ?? "";
    // Nested blocks hold elements of the same names (an idle `Enabled`?), so scalars are read with them taken out.
    const scalars = settings === "" ? "" : stripNestedBlocks(settings);
    const restart = settings === "" ? undefined : elementRaw(settings, "<RestartOnFailure", "</RestartOnFailure>");
    const timeTrigger = elementRaw(xml, "<TimeTrigger", "</TimeTrigger>");
    const repeat = timeTrigger === undefined ? undefined : elementRaw(timeTrigger, "<Repetition", "</Repetition>");
    return {
        command: elementText(xml, "<Command", "</Command>") ?? "",
        arguments: elementText(xml, "<Arguments", "</Arguments>") ?? "",
        logon: String(hasElement(xml, "<LogonTrigger")),
        boot: String(hasElement(xml, "<BootTrigger")),
        logonType: (elementText(xml, "<LogonType", "</LogonType>") ?? "").toLowerCase(),
        repeat: repeat === undefined ? "" : (elementText(repeat, "<Interval", "</Interval>") ?? ""),
        restart: restart === undefined ? "" : `${elementText(restart, "<Interval", "</Interval>") ?? ""}x${elementText(restart, "<Count", "</Count>") ?? ""}`,
        MultipleInstancesPolicy: settingFact(scalars, "<MultipleInstancesPolicy", "</MultipleInstancesPolicy>", SETTING_DEFAULTS["MultipleInstancesPolicy"]!),
        DisallowStartIfOnBatteries: settingFact(scalars, "<DisallowStartIfOnBatteries", "</DisallowStartIfOnBatteries>", SETTING_DEFAULTS["DisallowStartIfOnBatteries"]!),
        StopIfGoingOnBatteries: settingFact(scalars, "<StopIfGoingOnBatteries", "</StopIfGoingOnBatteries>", SETTING_DEFAULTS["StopIfGoingOnBatteries"]!),
        StartWhenAvailable: settingFact(scalars, "<StartWhenAvailable", "</StartWhenAvailable>", SETTING_DEFAULTS["StartWhenAvailable"]!),
        ExecutionTimeLimit: settingFact(scalars, "<ExecutionTimeLimit", "</ExecutionTimeLimit>", SETTING_DEFAULTS["ExecutionTimeLimit"]!),
        Enabled: settingFact(scalars, "<Enabled", "</Enabled>", SETTING_DEFAULTS["Enabled"]!),
        Priority: settingFact(scalars, "<Priority", "</Priority>", SETTING_DEFAULTS["Priority"]!),
    };
};

// The facts on which a task Windows holds differs from the one this build writes; empty when it is current. Pure.
export const windowsTaskDrift = (held: string, wanted: string): string[] => {
    const have = windowsTaskFacts(held);
    const want = windowsTaskFacts(wanted);
    return WINDOWS_TASK_FACT_KEYS.filter((name) => have[name] !== want[name]);
};

// Bytes a Windows tool printed, as text: UTF-16LE when it says so (a BOM) or looks it (every other byte NUL in an ASCII
// prefix), else UTF-8. Pure.
export const decodeToolOutput = (bytes: Buffer): string => {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
        return bytes.toString("utf16le", 2);
    }
    if (bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0) {
        return bytes.toString("utf16le");
    }
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
        return bytes.toString("utf8", 3);
    }
    return bytes.toString("utf8");
};

// The task as Windows holds it, or undefined when it cannot be read. PowerShell's export first, asked for UTF-8 so a
// path with a non-ASCII user name reads back as written; schtasks' own export where PowerShell is not there.
const readWindowsTaskXml = (spec: AutostartSpec): string | undefined => readTaskXmlNamed(spec.windowsRunValue);

const powershellExe = (): string => join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// A string inside a single-quoted PowerShell literal.
const psQuoted = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const readTaskXmlNamed = (name: string): string | undefined => {
    const script = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Export-ScheduledTask -TaskName ${psQuoted(name)} -TaskPath '\\'`;
    const tries: readonly (readonly [string, readonly string[]])[] = [
        [powershellExe(), ["-NoProfile", "-NonInteractive", "-Command", script]],
        [schtasksExe(), ["/query", "/tn", name, "/xml"]],
    ];
    for (const [command, args] of tries) {
        // PowerShell is the one here that can start children of its own; the blocking runner ends them with it.
        const result = runBoundedSyncBytes(command, args, { timeoutMs: TOOL_TIMEOUT_MS, maxStdoutBytes: 4 * 1024 * 1024 });
        const text = result.exitCode === 0 && result.stdout.bytes.length > 0 ? decodeToolOutput(result.stdout.bytes) : "";
        if (text.includes("<Task")) {
            return text;
        }
    }
    return undefined;
};

// What a login entry is now, against what this build would write there.
// - current: exactly what this build writes (or, for a task, the same action and settings);
// - missing: nothing there;
// - stale: this agent's command with an older build's settings, or for a task any difference at all;
// - foreign: a file-based entry launching another command, which a repair leaves to its install;
// - unknown: there, but it could not be read, which a repair leaves as it is.
export type EntryState = "current" | "missing" | "stale" | "foreign" | "unknown";

export interface EntryInspection {
    readonly kind: AutostartKind;
    readonly state: EntryState;
    // What differs, for a stale task: the facts named by windowsTaskFacts.
    readonly drift?: readonly string[];
}

const inspectWindowsTask = (spec: AutostartSpec, launcher: CliLauncher, stub: string): EntryInspection => {
    if (!windowsTaskExists(spec)) {
        // A machine that could not register a task before starts the agent from the Run value; the start's own repair
        // tries the task again.
        const hasRunValue = windowsRunValueExists(spec);
        return { kind: hasRunValue ? "run-key" : "task", state: hasRunValue ? "current" : "missing" };
    }
    const held = readWindowsTaskXml(spec);
    if (held === undefined) {
        return { kind: "task", state: "unknown" };
    }
    const drift = windowsTaskDrift(held, windowsTaskXml(spec, launcher, stub, windowsAccount()));
    return drift.length === 0 ? { kind: "task", state: "current" } : { kind: "task", state: "stale", drift };
};

/* ---- before anyone signs in: a second Windows task, started by the machine itself ---- */

/* THE LOGON TASK NEEDS SOMEBODY SIGNED IN (2026-10-15). Its InteractiveToken principal is what lets it register with no
   password and no elevation, and it is also why it can only run inside a signed-in session: the logon trigger fires at a
   sign-in, and the watchdog's repetitions are skipped while nobody is signed in. Windows Update restarts a PC at night
   by itself and leaves it at the sign-in screen, so a laptop used as a worker sat unreachable for 39 hours until someone
   came to it, with nothing broken.
   This task starts the agent when the machine starts, as the same user, with no session: the S4U principal ("whether the
   user is signed in or not", with no stored password). Its process has no desktop, so the agent it starts serves what
   needs none (its sandbox links and the WSL distros) and leaves the rest to the logon task's agent, which takes over at
   the next sign-in. Its watchdog is anchored two and a half minutes off the logon task's, so the two never coincide.
   Windows refuses both halves of it to a process that is not elevated ("Access is denied" for a boot trigger, and for an
   S4U principal, which needs the batch-logon right Task Scheduler grants as it registers one), so it is the one entry
   here that asks: turning it on or off is one UAC prompt on that PC. It is never registered unasked. */

const BEFORE_SIGN_IN_SUFFIX = "BeforeSignIn";
export const beforeSignInTaskName = (spec: AutostartSpec): string => `${spec.windowsRunValue}${BEFORE_SIGN_IN_SUFFIX}`;

export const windowsBeforeSignInTaskXml = (spec: AutostartSpec, launcher: CliLauncher, stub: string, account: string): string => {
    if (spec.beforeSignInArgs === undefined) {
        throw new Error(`${spec.id} has no start for before anyone signs in`);
    }
    return taskXml(
        {
            name: beforeSignInTaskName(spec),
            priority: TASK_PRIORITY[spec.windowsPriority ?? "below-normal"],
            description: `${spec.desktopComment}, from the moment this PC starts, before anyone signs in`,
            firstTrigger: `    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>`,
            watchdogFrom: "2020-01-01T00:02:30",
            logonType: "S4U",
            command: [...launcher, ...spec.beforeSignInArgs],
            logPath: spec.logPath,
        },
        stub,
        account,
    );
};

// `stale` is there and not the one this build writes (an older build's, a moved install's); `unknown` is unreadable.
export type BeforeSignInState = "on" | "off" | "stale" | "unknown";

// Why turning it on or off did not happen: the person said no to Windows' prompt, or the elevated call itself failed.
export class BeforeSignInRefused extends Error {
    constructor(
        message: string,
        readonly declined: boolean,
    ) {
        super(message);
    }
}

export interface BeforeSignIn {
    readonly state: () => BeforeSignInState;
    // Runs the task now, with no elevation: how its agent comes back after its own update. False where there is none.
    readonly start: () => boolean;
    // Each asks Windows for elevation, which shows the person at this PC a UAC prompt and waits for their answer.
    readonly enable: () => Promise<void>;
    readonly disable: () => Promise<void>;
}

// A person may take a while to come to the prompt; long enough for that, short of forever.
const ELEVATED_TIMEOUT_MS = 5 * 60_000;
// What PowerShell exits with when the person declined (ERROR_CANCELLED), so a no reads as a no and not as a failure.
const DECLINED_EXIT = 1223;

// schtasks run elevated through Start-Process, which is what raises the UAC prompt. Its own output cannot be captured
// across the elevation, so its exit code is the answer.
export const elevatedSchtasksScript = (schtasks: string, args: readonly string[]): string =>
    [
        "try {",
        `  $p = Start-Process -FilePath ${psQuoted(schtasks)} -ArgumentList ${psQuoted(quotedCommandLine(args))} -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
        "  exit $p.ExitCode",
        "} catch {",
        "  [Console]::Error.WriteLine($_.Exception.Message)",
        `  exit ${DECLINED_EXIT}`,
        "}",
    ].join("\n");

const runElevatedSchtasks = (args: readonly string[], doing: string): void => {
    const result = runBoundedSync(powershellExe(), ["-NoProfile", "-NonInteractive", "-Command", elevatedSchtasksScript(schtasksExe(), args)], {
        timeoutMs: ELEVATED_TIMEOUT_MS,
        output: "pipe",
    });
    if (result.spawnError !== undefined) {
        throw new BeforeSignInRefused(`${doing} failed: ${reason(result.spawnError)}`, false);
    }
    if (result.timedOut) {
        throw new BeforeSignInRefused(`${doing} waited ${ELEVATED_TIMEOUT_MS / 60_000} minutes for Windows' permission prompt to be answered`, true);
    }
    if (result.exitCode === DECLINED_EXIT) {
        const said = result.stderr.text.trim();
        throw new BeforeSignInRefused(`${doing} needs Windows' permission, and it was not given${said === "" ? "" : ` (${said})`}`, true);
    }
    if (result.exitCode !== 0) {
        throw new BeforeSignInRefused(`${doing} failed: schtasks exited ${result.exitCode}`, false);
    }
};

// Undefined where there is no such task to offer: not Windows, no stub to keep it silent, or an agent without the start.
export const beforeSignIn = (spec: AutostartSpec, launcher: CliLauncher): BeforeSignIn | undefined => {
    if (process.platform !== "win32" || spec.beforeSignInArgs === undefined) {
        return undefined;
    }
    const stub = windowsLaunchStub(launcher);
    if (stub === undefined) {
        return undefined;
    }
    const name = beforeSignInTaskName(spec);
    const wanted = (): string => windowsBeforeSignInTaskXml(spec, launcher, stub, windowsAccount());
    return {
        state: () => {
            if (!quietly(schtasksExe(), ["/query", "/tn", name])) {
                return "off";
            }
            const held = readTaskXmlNamed(name);
            if (held === undefined) {
                return "unknown";
            }
            return windowsTaskDrift(held, wanted()).length === 0 ? "on" : "stale";
        },
        enable: async () => {
            if (windowsAccount() === "") {
                throw new BeforeSignInRefused("this session names no user (USERNAME is unset), so the task has nobody to run as", false);
            }
            const xmlPath = join(await mkdtemp(join(tmpdir(), `${spec.id}-before-sign-in-`)), "task.xml");
            try {
                await writeFile(xmlPath, Buffer.from(`\uFEFF${wanted()}`, "utf16le"));
                runElevatedSchtasks(["/create", "/tn", name, "/xml", xmlPath, "/f"], "Registering the start before sign-in");
            } finally {
                await rm(dirname(xmlPath), { recursive: true, force: true });
            }
        },
        disable: async () => {
            if (!quietly(schtasksExe(), ["/query", "/tn", name])) {
                return;
            }
            runElevatedSchtasks(["/delete", "/tn", name, "/f"], "Removing the start before sign-in");
        },
        start: () => quietly(schtasksExe(), ["/run", "/tn", name]),
    };
};

// A systemd unit argument: double quotes with C escapes, the quoting systemd's own command-line parser reads.
const SYSTEMD_ESCAPE = /[\\"]/g;
const systemdQuoted = (value: string): string => `"${value.replace(SYSTEMD_ESCAPE, (ch) => `\\${ch}`)}"`;

// The PATH every supervised Linux start gives the agent, which a user manager or a bare `sh -c` would not (a Linux path).
export const supervisedPath = (home: string = homedir()): string => `${posix.join(home, ".local", "bin")}:/usr/local/bin:/usr/bin:/bin`;

// The one log roll every Linux supervisor runs before it opens the log: `$1` the log, `$2` the size that triggers it.
export const ROTATE_LOG_SH = `[ -f "$1" ] && [ "$(wc -c < "$1")" -ge "$2" ] && mv -f "$1" "$1.1"`;

// Restart=on-failure keeps a deliberate stop stopped, but needs the agent to exit non-zero on a signal (StartLimitIntervalSec,
// read only under [Unit], lets it restart forever); RestartForceExitStatus forces a restart anyway for SIGHUP/INT/TERM/PIPE,
// which systemd otherwise treats as clean. The agent's hang watchdog ends it with SIGKILL, which on-failure restarts.
// KillMode=process stops the agent's own process and nothing else: systemd's default ends the unit's whole cgroup, which
// took down what the agent had started to outlive it (an `ic` mid-swap, whose container was left parked with nothing
// started in its place, and Mutagen's daemon). What must not outlive it the agent ends itself as it stops.
export const systemdUserUnit = (spec: AutostartSpec, launcher: CliLauncher): string => {
    return `[Unit]
Description=${spec.desktopName}: ${spec.desktopComment}
After=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
ExecStartPre=-/bin/sh -c ${systemdQuoted(ROTATE_LOG_SH)} rotate ${systemdQuoted(spec.logPath)} ${LOG_ROTATE_BYTES}
ExecStart=${quotedCommandLine([...launcher, ...spec.foregroundArgs])}
StandardOutput=append:${spec.logPath}
StandardError=append:${spec.logPath}
Restart=on-failure
RestartSec=5
RestartForceExitStatus=SIGHUP SIGINT SIGTERM SIGPIPE
KillMode=process
Environment=PATH=${supervisedPath()}

[Install]
WantedBy=default.target
`;
};

// Exec args are quoted per the desktop-entry grammar.
export const linuxDesktopEntry = (spec: AutostartSpec, launcher: CliLauncher): string =>
    `[Desktop Entry]
Type=Application
Name=${spec.desktopName}
Comment=${spec.desktopComment}
Exec=${quotedCommandLine([...launcher, ...spec.foregroundArgs])}
X-GNOME-Autostart-enabled=true
`;

// RunAtLoad starts it at login; KeepAlive restarts it afterwards, but only when it exits non-zero — the same bargain
// systemd's `Restart=on-failure` makes, and it lines up with this agent's own exits (0 for every deliberate stop,
// 128+SIGNAL otherwise). An exit by signal (the hang watchdog's SIGKILL) is not a successful one, so it is restarted too. Without it a crashed agent stayed dead until the next login, with nothing watching.
export const macLaunchAgentXml = (spec: AutostartSpec, agent: LaunchAgentSpec, launcher: CliLauncher): string =>
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>${agent.label}</string>
    <key>ProgramArguments</key>
    <array>
${[...launcher, ...spec.foregroundArgs].map((arg) => `        <string>${arg}</string>`).join("\n")}
    </array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key>
    <dict><key>SuccessfulExit</key><false/></dict>
    <key>StandardOutPath</key><string>${spec.logPath}</string>
    <key>StandardErrorPath</key><string>${spec.logPath}</string>
</dict>
</plist>
`;

// Who restarts the agent once registered: the word the running process stamps beside its pid, so readers know.
export type AutostartKind = "task" | "run-key" | "systemd" | "launchd" | "xdg" | "none";

export interface Autostart {
    // Writes the login entry, or with `repair` only puts back one that is missing or rewrites one whose content is not
    // what this build writes (inspect's `stale`); never starts anything.
    readonly register: (options?: { readonly repair?: boolean }) => Promise<AutostartKind>;
    // The entry as it stands against what this build writes, changing nothing.
    readonly inspect: () => Promise<EntryInspection>;
    // Whether any mechanism holds an entry under this spec's names, whatever it launches: what retiring one asks.
    readonly present: () => Promise<boolean>;
    // Starts the agent through its entry; false where the entry cannot start one and the caller has to spawn it.
    readonly start: () => Promise<boolean>;
    // Clears every mechanism's entry, since which one is in force depends on what the last register found.
    readonly unregister: () => Promise<void>;
}

// Whether a repair leaves the task as it is: when it is there and current, or could not be read (nothing is rewritten
// on a guess). A stale one is said with what differs, and written again; a missing one (a Run value standing in for it
// included) is registered again, as every start has always tried.
const keepsTask = (inspection: EntryInspection, spec: AutostartSpec, log: Log): boolean => {
    if (inspection.kind === "task" && inspection.state === "stale") {
        log(`the "${spec.windowsRunValue}" logon task differs from what this agent writes (${(inspection.drift ?? []).join(", ")}): writing it again.`);
        return false;
    }
    return inspection.kind === "task" && (inspection.state === "current" || inspection.state === "unknown");
};

// The stub is what makes a logon task silent, so without one the task is not offered: a console window at every
// logon and every watchdog tick is worse than the Run key. A machine that cannot register a task still starts at login.
const windowsAutostart = (spec: AutostartSpec, launcher: CliLauncher, log: Log): Autostart => ({
    inspect: async () => {
        const stub = windowsLaunchStub(launcher);
        if (stub === undefined) {
            return await Promise.resolve({ kind: "run-key" as const, state: windowsRunValueExists(spec) ? ("current" as const) : ("missing" as const) });
        }
        return await Promise.resolve(inspectWindowsTask(spec, launcher, stub));
    },
    present: async () => await Promise.resolve(windowsTaskExists(spec) || windowsRunValueExists(spec)),
    register: async ({ repair = false } = {}) => {
        const stub = windowsLaunchStub(launcher);
        if (stub === undefined) {
            log(
                `note: ${WINDOWS_LAUNCH_STUB} isn't installed beside this agent, so ${spec.id} will start at login through a console window that flashes on the desktop. Re-run the install command from the capability card to get it.`,
            );
        } else if (repair && keepsTask(inspectWindowsTask(spec, launcher, stub), spec, log)) {
            return "task";
        } else {
            try {
                await registerWindowsTask(spec, launcher, stub, log);
                return "task";
            } catch (error) {
                log(
                    `note: couldn't register a logon task for ${spec.id} (${reason(error)}); falling back to a login entry that starts it once and is not supervised.`,
                );
            }
        }
        if (repair && windowsRunValueExists(spec)) {
            return "run-key";
        }
        register(regExe(), windowsRunAddArgs(spec, launcher, stub));
        return "run-key";
    },
    // IgnoreNew makes a second /run while one runs a no-op, so the caller may repeat it while it waits.
    start: async () => await Promise.resolve(quietly(schtasksExe(), windowsTaskRunArgs(spec))),
    unregister: async () => {
        runTool(schtasksExe(), windowsTaskDeleteArgs(spec), "ignore");
        clearWindowsRunValue(spec.windowsRunValue);
        return await Promise.resolve();
    },
});

// What a login entry's file holds now; undefined when it is not there (or cannot be read, which a rewrite then settles).
// an unreadable entry is one to write again, the same as a missing one
const currentEntry = async (path: string): Promise<string | undefined> => await readFile(path, "utf8").catch(() => undefined);

// Whether `repair` may leave a file-based entry as it is: when it holds exactly what this build would write, or when it
// launches something else (another install's entry, which a repair is not the moment to take over). An entry launching
// this same command with an older build's settings (a unit without KillMode=process, say) is rewritten, since its
// supervisor keeps reading the old one. `launch` picks out the part of an entry that names what it starts.
export const entryCurrent = (current: string | undefined, wanted: string, launch: (entry: string) => string | undefined): boolean => {
    const state = fileEntryState(current, wanted, launch);
    return state === "current" || state === "foreign";
};

// The same reading, said as an EntryState. Pure.
export const fileEntryState = (current: string | undefined, wanted: string, launch: (entry: string) => string | undefined): EntryState => {
    if (current === undefined) {
        return "missing";
    }
    if (current === wanted) {
        return "current";
    }
    return launch(current) === launch(wanted) ? "stale" : "foreign";
};

// What each kind of entry starts: the line under its key, or for a plist its argument array.
const launchLine =
    (key: string) =>
    (entry: string): string | undefined => {
        let start = 0;
        while (start <= entry.length) {
            const end = entry.indexOf("\n", start);
            const stop = end === -1 ? entry.length : end;
            if (entry.startsWith(key, start)) {
                return entry.slice(start, stop);
            }
            if (end === -1) {
                return undefined;
            }
            start = end + 1;
        }
        return undefined;
    };
const plistArguments = (entry: string): string | undefined => {
    const from = entry.indexOf("<key>ProgramArguments</key>");
    return from < 0 ? undefined : entry.slice(from, entry.indexOf("</array>", from));
};

// Whether anything reads `~/.config/autostart` when this machine boots: a desktop session does, and so does Intentic OS
// itself, with no login and no systemd (`programs_service` in _hosts/os/base/programs.blood). Pure.
export const autostartFolderIsRead = (desktop: string | undefined, intenticOs: boolean): boolean => desktop !== undefined || intenticOs;

// Where Intentic OS says it is one; INTENTIC_OS_RELEASE_PATH in sandbox-contract, which this package does not depend on.
const INTENTIC_OS_RELEASE = "/usr/lib/intentic-os/release.json";

// Intentic OS runs what the folder names from the moment an entry is written, and an entry written again starts what has
// ended; one that runs is left alone. So writing it is how its agent is started, and a caller that also started one itself
// would race it (jurek, 2026-12-26: the loser left at once, and connecting the computer was reported as failed).
export const startByWriting = async (file: string, release: string = INTENTIC_OS_RELEASE): Promise<boolean> => {
    const entry = existsSync(release) ? await currentEntry(file) : undefined;
    if (entry === undefined) {
        return false;
    }
    await writeFile(file, entry, { mode: 0o644 });
    return true;
};

// Exactly one of a systemd user unit or an XDG entry is written, never both, or a desktop machine starts it twice.
const linuxAutostart = (spec: AutostartSpec, launcher: CliLauncher, log: Log): Autostart => ({
    inspect: async () => {
        if (systemdUserAvailable()) {
            return { kind: "systemd", state: fileEntryState(await currentEntry(systemdUnitPath(spec)), systemdUserUnit(spec, launcher), launchLine("ExecStart=")) };
        }
        return { kind: "xdg", state: fileEntryState(await currentEntry(linuxDesktopPath(spec)), linuxDesktopEntry(spec, launcher), launchLine("Exec=")) };
    },
    present: async () => existsSync(systemdUnitPath(spec)) || existsSync(linuxDesktopPath(spec)),
    register: async ({ repair = false } = {}) => {
        // A machine systemd booted gets a user manager where its login started none (user-manager.ts).
        if (await ensureUserManager(spec)) {
            const unit = systemdUnitPath(spec);
            const wanted = systemdUserUnit(spec, launcher);
            if (repair && entryCurrent(await currentEntry(unit), wanted, launchLine("ExecStart="))) {
                return "systemd";
            }
            await rm(linuxDesktopPath(spec), { force: true });
            await mkdir(dirname(unit), { recursive: true });
            await writeFile(unit, wanted, { mode: 0o644 });
            if (lingerOn() !== true) {
                await enableLinger(spec);
            }
            // daemon-reload so a rewritten unit is picked up, not the version systemd already parsed.
            runTool("systemctl", ["--user", "daemon-reload"], "ignore");
            register("systemctl", ["--user", "enable", systemdUnitName(spec)]);
            log(`${systemdUnitName(spec)} is registered to run at boot. Follow it with: tail -f ${spec.logPath}`);
            return "systemd";
        }
        const file = linuxDesktopPath(spec);
        const entry = linuxDesktopEntry(spec, launcher);
        if (!(repair && entryCurrent(await currentEntry(file), entry, launchLine("Exec=")))) {
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, entry, { mode: 0o644 });
        }
        if (!autostartFolderIsRead(process.env["XDG_CURRENT_DESKTOP"], existsSync(INTENTIC_OS_RELEASE))) {
            log(
                `note: this machine has neither a systemd user manager nor a desktop session, so nothing will start ${spec.id} at boot. It runs until this machine restarts.`,
            );
        }
        return "xdg";
    },
    start: async () =>
        systemdUserAvailable()
            ? (await currentEntry(systemdUnitPath(spec))) !== undefined && quietly("systemctl", ["--user", "start", systemdUnitName(spec)])
            : await startByWriting(linuxDesktopPath(spec)),
    // Both mechanisms, unconditionally: the one left behind would resurrect the agent at the next boot. `--now` stops it.
    unregister: async () => {
        const unit = systemdUnitPath(spec);
        const hadUnit = existsSync(unit);
        const booted = systemdBooted();
        const disabled = booted && quietly("systemctl", ["--user", "disable", "--now", systemdUnitName(spec)]);
        await rm(unit, { force: true });
        if (booted && (hadUnit || disabled)) {
            runTool("systemctl", ["--user", "daemon-reload"], "ignore");
        }
        await rm(linuxDesktopPath(spec), { force: true });
    },
});

// launchd reads the LaunchAgents directory at login, so the file alone is the whole of "resume at boot".
const macAutostart = (spec: AutostartSpec, agent: LaunchAgentSpec, launcher: CliLauncher): Autostart => {
    const plist = macPlistPath(agent);
    const domain = `gui/${process.getuid?.() ?? 0}`;
    return {
        inspect: async () => ({ kind: "launchd", state: fileEntryState(await currentEntry(plist), macLaunchAgentXml(spec, agent, launcher), plistArguments) }),
        present: async () => await Promise.resolve(existsSync(plist)),
        register: async ({ repair = false } = {}) => {
            const wanted = macLaunchAgentXml(spec, agent, launcher);
            if (!(repair && entryCurrent(await currentEntry(plist), wanted, plistArguments))) {
                await mkdir(dirname(plist), { recursive: true });
                await writeFile(plist, wanted, { mode: 0o644 });
            }
            return "launchd";
        },
        // A job already loaded refuses a second bootstrap; kickstart is what starts a loaded job that is not running.
        start: async () =>
            await Promise.resolve(
                existsSync(plist) && (quietly("launchctl", ["bootstrap", domain, plist]) || quietly("launchctl", ["kickstart", `${domain}/${agent.label}`])),
            ),
        unregister: async () => {
            const bootedOut = quietly("launchctl", ["bootout", `${domain}/${agent.label}`]);
            if (!bootedOut && existsSync(plist)) {
                runTool("launchctl", ["unload", plist], "ignore");
            }
            await rm(plist, { force: true });
        },
    };
};

// Where there is nothing to register with, or no LaunchAgent spec on macOS, it says so instead of writing a file
// nothing reads.
const noAutostart = (spec: AutostartSpec, log: Log): Autostart => ({
    inspect: async () => await Promise.resolve({ kind: "none" as const, state: "current" as const }),
    present: async () => await Promise.resolve(false),
    register: async () => {
        log(`note: ${spec.id} has no login autostart on ${process.platform}; it runs until this machine restarts.`);
        return await Promise.resolve("none");
    },
    start: async () => await Promise.resolve(false),
    unregister: async () => await Promise.resolve(),
});

const mechanismFor = (spec: AutostartSpec, launcher: CliLauncher, log: Log): Autostart => {
    if (process.platform === "win32") {
        return windowsAutostart(spec, launcher, log);
    }
    if (process.platform === "linux") {
        return linuxAutostart(spec, launcher, log);
    }
    if (process.platform === "darwin" && spec.launchAgent !== undefined) {
        return macAutostart(spec, spec.launchAgent, launcher);
    }
    return noAutostart(spec, log);
};

// Best-effort throughout: a failed registration costs resume-after-reboot, never the session already running.
export const autostart = (spec: AutostartSpec, launcher: CliLauncher, log: Log): Autostart => {
    const mechanism = mechanismFor(spec, launcher, log);
    return {
        register: async (options) => {
            try {
                return await ensureLogFolder(spec.logPath).then(async () => await mechanism.register(options));
            } catch (error) {
                log(spec.failureNote(reason(error)));
                return "none";
            }
        },
        // an entry that cannot be read is one a repair leaves alone (EntryState's `unknown`)
        inspect: async () => await mechanism.inspect().catch(() => ({ kind: "none" as const, state: "unknown" as const })),
        present: async () => await mechanism.present(),
        start: async () => await mechanism.start().catch(() => false),
        unregister: async () => {
            try {
                await mechanism.unregister();
            } catch (error) {
                log(`note: couldn't remove the login-autostart entry for ${spec.id} (${reason(error)}).`);
            }
        },
    };
};
