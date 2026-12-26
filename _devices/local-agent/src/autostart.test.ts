import { HOST_STATE_ROOT } from "@intentic/constants";
import {
    autostartFolderIsRead,
    decodeToolOutput,
    elevatedSchtasksScript,
    entryCurrent,
    fileEntryState,
    macLaunchAgentXml,
    ROTATE_LOG_SH,
    systemdUserUnit,
    windowsRunAddArgs,
    windowsRunDeleteArgs,
    windowsTaskCreateArgs,
    windowsTaskDeleteArgs,
    windowsTaskDrift,
    windowsBeforeSignInTaskXml,
    windowsTaskXml,
    type AutostartSpec,
    type LaunchAgentSpec,
} from "./autostart.js";
import { LOG_ROTATE_BYTES } from "./detached.js";
import type { CliLauncher } from "./launcher.js";

const NODE: CliLauncher = ["/usr/bin/node", `${HOST_STATE_ROOT}/sync/dist/cli.js`];
const BINARY: CliLauncher = ["/home/dev/.intentic/sync/bin/intentic-sync"];

const LAUNCH_AGENT: LaunchAgentSpec = { label: "dev.intentic.sync-mirror" };
const LOG = "/home/dev/.intentic/sync/mirror.log";

const SPEC: AutostartSpec = {
    id: "intentic-sync-mirror",
    windowsRunValue: "IntenticSyncMirror",
    desktopName: "Intentic Sync Mirror",
    desktopComment: "Mirror the intentic sandbox's workspace ports onto localhost",
    logPath: LOG,
    launchAgent: LAUNCH_AGENT,
    detachedArgs: ["mirror"],
    foregroundArgs: ["mirror", "--watch"],
    failureNote: (reason) => `nope: ${reason}`,
};

// Settings each supervisor gets wrong by default; every line kept here stopped or orphaned an agent without it.
describe("macLaunchAgentXml", () => {
    it("runs the foreground command, restarted after a crash but not after a deliberate stop", () => {
        const plist = macLaunchAgentXml(SPEC, LAUNCH_AGENT, NODE);
        const args = /<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? "";
        expect([...args.matchAll(/<string>(.*?)<\/string>/g)].map((match) => match[1])).toEqual([...NODE, "mirror", "--watch"]);
        expect(plist).toContain("<dict><key>SuccessfulExit</key><false/></dict>");
        expect(plist).not.toContain("<key>KeepAlive</key><true/>");
    });
});

describe("systemdUserUnit", () => {
    const unit = systemdUserUnit(SPEC, BINARY);
    const [unitSection, service] = [unit.slice(0, unit.indexOf("[Service]")), unit.slice(unit.indexOf("[Service]"))];

    // KillMode: systemd's default ends the unit's whole cgroup, so an `ic` mid-swap died with the agent and left the
    // sandbox parked. RestartForceExitStatus: systemd calls these signals a clean exit. StartLimitIntervalSec is read
    // only under [Unit]; under [Service] it is ignored and systemd gives up after a few restarts.
    it("restarts a crashed agent for good, leaves a stopped one stopped, and spares what it started", () => {
        expect(service).toContain(`ExecStart="${BINARY[0]}" "mirror" "--watch"`);
        for (const setting of ["Restart=on-failure", "KillMode=process", "RestartForceExitStatus=SIGHUP SIGINT SIGTERM SIGPIPE"]) {
            expect(service.split("\n")).toContain(setting);
        }
        expect(unitSection).toContain("\nStartLimitIntervalSec=0\n");
        expect(service).not.toContain("StartLimitIntervalSec");
    });

    // systemd opens the log, so the roll happens before it does, and may fail (`-`) without keeping the agent down.
    it("rolls an oversized log before systemd opens it, and starts anyway if it cannot", () => {
        const rotate = /^ExecStartPre=-\/bin\/sh -c "((?:[^"\\]|\\.)*)" rotate "([^"]*)" (\d+)$/m.exec(unit);
        // What systemd's parser hands `sh -c`: the double-quoted word with its C escapes undone, which must be the script.
        expect(rotate?.[1]?.replaceAll(/\\(.)/g, "$1")).toBe(ROTATE_LOG_SH);
        expect(rotate?.slice(2)).toEqual([LOG, String(LOG_ROTATE_BYTES)]);
    });
});

// An entry starting this same command is kept only when it holds exactly what this build writes; one starting something
// else is another install's, and a checkout run in the foreground must not take it over.
describe("an entry already on disk", () => {
    const launch = (entry: string): string | undefined => entry.split("\n").find((line) => line.startsWith("Exec="));
    it.each([
        ["missing", undefined, false],
        ["current", "Exec=a\nX=1", true],
        ["stale", "Exec=a\nX=0", false],
        ["foreign", "Exec=b\nX=1", true],
    ] as const)("is %s, and rewritten only when missing or stale", (state, held, kept) => {
        expect(fileEntryState(held, "Exec=a\nX=1", launch)).toBe(state);
        expect(entryCurrent(held, "Exec=a\nX=1", launch)).toBe(kept);
    });
});

const STUB = "C:\\Users\\dev\\.intentic\\sync\\bin\\intentic-launch.exe";

// The command line Task Scheduler decodes from the task's XML.
const argumentsOf = (xml: string): string => (/<Arguments>(.*)<\/Arguments>/.exec(xml)?.[1] ?? "").replaceAll("&quot;", `"`);

describe("windowsTaskXml", () => {
    const xml = windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar");

    // A task is "running" only while its action process is: without --wait every watchdog repetition starts another agent.
    it("holds the task open for as long as the agent runs, and checks on it without starting a second", () => {
        expect(xml).toContain(`<Command>${STUB}</Command>`);
        expect(argumentsOf(xml)).toBe(`"--log" "${LOG}" "--wait" "--" "${BINARY[0]}" "mirror" "--watch"`);
        expect(xml).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
        expect(xml).toContain("<StopAtDurationEnd>false</StopAtDurationEnd>");
    });

    // Real Task Scheduler refused a draft whole: a schema-1.2 task may not carry 1.4 nodes.
    it("carries nothing newer than the schema version it declares", () => {
        expect(xml).toContain(`<Task version="1.2"`);
        expect(xml).not.toMatch(/UseUnifiedSchedulingEngine|DisallowStartOnRemoteAppSession/);
    });

    it("is deleted by the name it was created with", () => {
        const name = (args: readonly string[]): string | undefined => args[args.indexOf("/tn") + 1];
        expect(name(windowsTaskDeleteArgs(SPEC))).toBe(name(windowsTaskCreateArgs(SPEC, "C:\\Temp\\t.xml")));
    });
});

/* The repair compares the task Windows holds with the one this build writes (2026-10-05): it used to ask only whether
   one existed, so a task from an older build, or one pointing at a moved install, was never brought up to date. */
describe("windowsTaskDrift", () => {
    const wanted = windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar");
    // What Export-ScheduledTask hands back for that same task: ids on the triggers, the settings Windows holds at their
    // default left out, its own extra nodes, quotes unescaped.
    const exported = wanted
        .replace("<LogonTrigger>", '<LogonTrigger id="logon">')
        .replace("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>", "")
        .replace("<Enabled>true</Enabled>\n    <Hidden>", "<Hidden>")
        .replace("<IdleSettings>", "<IdleSettings>\n      <Duration>PT10M</Duration>\n      <Enabled>false</Enabled>")
        .replaceAll("&quot;", '"');

    it("reads a task Windows exports as the one this build writes", () => {
        expect(windowsTaskDrift(exported, wanted)).toEqual([]);
    });

    it("names what an older build's task, or a moved install's, does differently", () => {
        const unsupervised = exported.replace(/"--wait" /, "").replace(/<RestartOnFailure>[\s\S]*?<\/RestartOnFailure>/, "");
        expect(windowsTaskDrift(unsupervised, wanted)).toEqual(["arguments", "restart"]);
        const moved = exported.replaceAll("C:\\Users\\dev", "D:\\old");
        expect(windowsTaskDrift(moved, wanted)).toEqual(["command"]);
        const limited = exported.replace("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>", "").replace("<Interval>PT5M</Interval>", "<Interval>PT1H</Interval>");
        expect(windowsTaskDrift(limited, wanted)).toEqual(["repeat", "ExecutionTimeLimit"]);
        expect(windowsTaskDrift(exported.replace("<Hidden>", "<Enabled>false</Enabled>\n    <Hidden>"), wanted)).toEqual(["Enabled"]);
    });

    // Windows leaves a below-normal priority (7, its default) out of an export, as it does on a real one (2026-11-18).
    it("reads an older task's priority as below normal, and rewrites it for an agent a person waits on", () => {
        expect(wanted).toContain("<Priority>7</Priority>");
        expect(windowsTaskDrift(exported.replace("<Priority>7</Priority>", ""), wanted)).toEqual([]);
        const interactive = windowsTaskXml({ ...SPEC, windowsPriority: "normal" }, BINARY, STUB, "OMEN\\radar");
        expect(interactive).toContain("<Priority>5</Priority>");
        expect(windowsTaskDrift(exported.replace("<Priority>7</Priority>", ""), interactive)).toEqual(["Priority"]);
        expect(windowsTaskDrift(interactive, interactive)).toEqual([]);
    });

    // schtasks prints its export as UTF-16 where PowerShell was asked for UTF-8; both must read back as the same text.
    it("reads a tool's output in either encoding", () => {
        expect(decodeToolOutput(Buffer.from("\uFEFF<Task>é</Task>", "utf16le"))).toBe("<Task>é</Task>");
        expect(decodeToolOutput(Buffer.from("<Task>é</Task>", "utf16le"))).toBe("<Task>é</Task>");
        expect(decodeToolOutput(Buffer.from("<Task>é</Task>", "utf8"))).toBe("<Task>é</Task>");
    });
});

/* Before anyone signs in: a second task the machine itself starts, so a PC Windows Update restarted at night answers. */
describe("windowsBeforeSignInTaskXml", () => {
    const xml = windowsBeforeSignInTaskXml({ ...SPEC, beforeSignInArgs: ["mirror", "--watch", "--before-sign-in"] }, BINARY, STUB, "OMEN\\radar");
    const logon = windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar");

    it("runs the before-sign-in start at boot, held open, with no stored password", () => {
        expect(argumentsOf(xml)).toBe(`"--log" "${LOG}" "--wait" "--" "${BINARY[0]}" "mirror" "--watch" "--before-sign-in"`);
        expect(xml).toContain("<LogonType>S4U</LogonType>");
        // The logon task cannot pass for this one, nor share its name.
        expect(windowsTaskDrift(logon, xml)).toEqual(expect.arrayContaining(["logon", "boot", "logonType"]));
        expect(xml).toContain("<URI>\\IntenticSyncMirrorBeforeSignIn</URI>");
    });

    // Both re-check every five minutes; anchored apart, the two never start an agent in the same instant.
    it("keeps its watchdog off the logon task's beat", () => {
        const anchor = (task: string): string | undefined => /<StartBoundary>(.*?)</.exec(task)?.[1];
        expect(anchor(xml)).not.toBe(anchor(logon));
    });
});

describe("elevatedSchtasksScript", () => {
    // One command line inside one single-quoted literal: a quote in a user name must not end it.
    it("quotes every argument once, and a quote in a path twice for PowerShell", () => {
        const script = elevatedSchtasksScript("C:\\Windows\\System32\\schtasks.exe", ["/create", "/xml", "C:\\Users\\O'Neil\\t.xml", "/f"]);
        expect(script).toContain(`-ArgumentList '"/create" "/xml" "C:\\Users\\O''Neil\\t.xml" "/f"'`);
    });
});

// The unsupervised fallback, for a machine whose Task Scheduler refuses the task.
describe("windowsRunAddArgs", () => {
    it("starts the foreground agent through the stub, and the detached one where a console would stay open", () => {
        expect(windowsRunAddArgs(SPEC, NODE, STUB).at(-2)).toBe(`"${STUB}" "--log" "${LOG}" "--" "${NODE[0]}" "${NODE[1]}" "mirror" "--watch"`);
        expect(windowsRunAddArgs(SPEC, NODE).at(-2)).toBe(`"${NODE[0]}" "${NODE[1]}" "mirror"`);
    });

    it("deletes exactly the value it adds, or uninstall leaves the agent resurrecting at every login", () => {
        const added = windowsRunAddArgs(SPEC, BINARY, STUB);
        expect(windowsRunDeleteArgs(SPEC)).toEqual(["delete", added[1]!, "/v", added[3]!, "/f"]);
    });
});

describe("autostartFolderIsRead", () => {
    it("is so in a desktop session and on Intentic OS, and not on a machine with neither", () => {
        expect(autostartFolderIsRead("ubuntu:GNOME", false)).toBe(true);
        expect(autostartFolderIsRead(undefined, true)).toBe(true);
        expect(autostartFolderIsRead(undefined, false)).toBe(false);
    });
});
