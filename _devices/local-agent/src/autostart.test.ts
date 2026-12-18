import { homedir } from "node:os";
import { HOST_STATE_ROOT } from "@intentic/constants";
import {
    beforeSignInTaskName,
    decodeToolOutput,
    elevatedSchtasksScript,
    entryCurrent,
    fileEntryState,
    linuxDesktopEntry,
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

// Tests the string/argv builders only; register/unregister side effects are exercised in the field. Pins that each
// launches the spec's command verbatim, covering both launcher shapes (script, compiled binary).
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

describe("macLaunchAgentXml", () => {
    it("runs the launcher with the FOREGROUND args, RunAtLoad, and logs where the spec says", () => {
        const plist = macLaunchAgentXml(SPEC, LAUNCH_AGENT, NODE);
        expect(plist).toContain("<key>Label</key><string>dev.intentic.sync-mirror</string>");
        expect(plist).toContain("<string>/usr/bin/node</string>");
        expect(plist).toContain("<string>/opt/intentic/sync/dist/cli.js</string>");
        expect(plist).toContain("<string>mirror</string>");
        expect(plist).toContain("<string>--watch</string>");
        expect(plist).toContain("<key>RunAtLoad</key><true/>");
        expect(plist).toContain("mirror.log");
    });

    it("passes a compiled binary no entry argument", () => {
        const plist = macLaunchAgentXml(SPEC, LAUNCH_AGENT, BINARY);
        expect(plist).toContain("<string>/home/dev/.intentic/sync/bin/intentic-sync</string>");
        expect(plist).not.toContain("cli.js");
        // Command must be the first arg after the executable, or stricli reads the wrong token.
        expect(plist.indexOf("<string>mirror</string>")).toBeGreaterThan(plist.indexOf("intentic-sync</string>"));
    });

    // The same bargain systemd's Restart=on-failure makes, and the reason it can be made here: the agent exits 0 for
    // every deliberate stop. A bare <true/> would restart one, which is what makes `run --stop` mean nothing.
    it("restarts a crashed agent but leaves a clean exit stopped", () => {
        const plist = macLaunchAgentXml(SPEC, LAUNCH_AGENT, BINARY);
        expect(plist).toContain("<key>KeepAlive</key>");
        expect(plist).toContain("<dict><key>SuccessfulExit</key><false/></dict>");
        expect(plist).not.toContain("<key>KeepAlive</key><true/>");
    });
});

// An XDG autostart entry needs a graphical login and never fires on a headless box (server, container, WSL); a
// systemd user unit does.
describe("systemdUserUnit", () => {
    it("runs the launcher with the FOREGROUND args, since systemd supervises what it starts", () => {
        const unit = systemdUserUnit(SPEC, NODE);
        expect(unit).toContain('ExecStart="/usr/bin/node" "/opt/intentic/sync/dist/cli.js" "mirror" "--watch"');
        expect(unit).toContain("Type=simple");
    });

    it("execs a compiled binary with the command directly", () => {
        expect(systemdUserUnit(SPEC, BINARY)).toContain('ExecStart="/home/dev/.intentic/sync/bin/intentic-sync" "mirror" "--watch"');
    });

    it("is wanted by default.target, or `enable` has nothing to hook it to at boot", () => {
        expect(systemdUserUnit(SPEC, BINARY)).toContain("WantedBy=default.target");
    });

    // Restart=on-failure, not always, so a deliberate stop stays stopped; the agent must exit non-zero on a signal, or
    // the stop looks clean.
    it("restarts on failure but not on a clean stop", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        expect(unit).toContain("Restart=on-failure");
        expect(unit).not.toContain("Restart=always");
    });

    // systemd's default ends the unit's whole cgroup with the agent: an `ic` it had started mid-swap died with it and left
    // the sandbox's container parked with nothing started in its place, and Mutagen's daemon, meant to outlive the agent,
    // went too. Only the agent's own process is stopped; what must not outlive it, the agent ends itself.
    it("stops only the agent's own process, leaving what it started to outlive it", () => {
        expect(systemdUserUnit(SPEC, BINARY)).toContain("\nKillMode=process\n");
    });

    // Without StartLimitIntervalSec=0, systemd gives up after a few restarts and silently parks the unit in `failed`. It is
    // read only under [Unit]: under [Service] systemd ignores it ("Unknown key") and the default limit applies.
    it("never gives up on a unit that keeps restarting", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        const unitSection = unit.slice(0, unit.indexOf("[Service]"));
        expect(unitSection).toContain("\nStartLimitIntervalSec=0\n");
        expect(unit.slice(unit.indexOf("[Service]"))).not.toContain("StartLimitIntervalSec");
    });

    // systemd treats SIGHUP/SIGINT/SIGTERM/SIGPIPE as a clean exit; RestartForceExitStatus overrides that so a
    // signal-killed agent still restarts.
    it("forces a restart after the signals systemd would call a clean exit", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        expect(unit).toContain("RestartForceExitStatus=SIGHUP SIGINT SIGTERM SIGPIPE");
    });

    // A systemd user unit does not inherit a login shell's PATH; both agents shell out to git/ssh, so PATH must include
    // those tools explicitly.
    it("sets a PATH that includes the shells-out targets", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        expect(unit).toContain(`Environment=PATH=${homedir()}/.local/bin:/usr/local/bin:/usr/bin:/bin`);
    });

    // Routes agent output to the agent's own log, not journald, matching what `status` and the docs point to. `append:`,
    // not `file:`, keeps the log across restarts.
    it("writes the agent's output to the agent's own log, appending across restarts", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        expect(unit).toContain(`StandardOutput=append:${LOG}`);
        expect(unit).toContain(`StandardError=append:${LOG}`);
    });

    // Appending across restarts is what makes the log useful and what makes it grow forever. systemd opens the file,
    // so the roll has to happen before it does — and be allowed to fail (`-`), since a log that will not roll must
    // never be the reason the agent does not start.
    it("rolls an oversized log before systemd opens it, and starts anyway if it cannot", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        const rotate = /^ExecStartPre=-\/bin\/sh -c "((?:[^"\\]|\\.)*)" rotate "([^"]*)" (\d+)$/m.exec(unit);
        // What systemd's parser hands `sh -c`: the double-quoted word with its C escapes undone, which must be the script.
        expect(rotate?.[1]?.replaceAll(/\\(.)/g, "$1")).toBe(ROTATE_LOG_SH);
        expect(rotate?.slice(2)).toEqual([LOG, String(LOG_ROTATE_BYTES)]);
    });
});

// A repair used to put back only a MISSING entry, so a unit an older build wrote kept its old rules for good: the
// systemd default KillMode above never left a machine that had once registered. An entry starting this same command is
// kept only when it holds exactly what this build writes; one starting something else is another install's.
describe("entryCurrent", () => {
    const execStart = (entry: string): string | undefined => entry.split("\n").find((line) => line.startsWith("ExecStart="));

    it("rewrites a missing entry, or this command's entry with an older build's settings", () => {
        const unit = systemdUserUnit(SPEC, BINARY);
        expect(entryCurrent(unit, unit, execStart)).toBe(true);
        expect(entryCurrent(unit.replace("KillMode=process\n", ""), unit, execStart)).toBe(false);
        expect(entryCurrent(undefined, unit, execStart)).toBe(false);
    });

    // A checkout run in the foreground repairs its supervisor too, and must not take over the installed agent's unit.
    it("leaves an entry that starts another install alone", () => {
        expect(entryCurrent(systemdUserUnit(SPEC, NODE), systemdUserUnit(SPEC, BINARY), execStart)).toBe(true);
    });
});

describe("linuxDesktopEntry", () => {
    it("is an autostart Application entry that quotes the launcher and runs the foreground args", () => {
        const entry = linuxDesktopEntry(SPEC, NODE);
        expect(entry).toContain("Type=Application");
        expect(entry).toContain("Name=Intentic Sync Mirror");
        expect(entry).toContain('Exec="/usr/bin/node" "/opt/intentic/sync/dist/cli.js" "mirror" "--watch"');
        expect(entry).toContain("X-GNOME-Autostart-enabled=true");
    });

    it("execs a compiled binary with the command directly", () => {
        expect(linuxDesktopEntry(SPEC, BINARY)).toContain('Exec="/home/dev/.intentic/sync/bin/intentic-sync" "mirror" "--watch"');
    });
});

// HKCU Run key, like Mutagen's daemon register: the UNSUPERVISED fallback, for a machine with no launcher stub beside
// the agent or one whose Task Scheduler refuses the registration below.
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

const STUB = "C:\\Users\\dev\\.intentic\\sync\\bin\\intentic-launch.exe";

// What the Run key cannot do: come back. A logon trigger alone still leaves an agent that died at 10am dead until
// tomorrow's sign-in, so the supervision here is three separate mechanisms and every one of them is load-bearing.
describe("windowsTaskXml", () => {
    const xml = windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar");

    // A task is "running" only while its ACTION process is. Without --wait the stub exits immediately, the task reads
    // as finished the instant it starts, and every watchdog repetition launches another agent.
    it("holds the task open for as long as the agent runs", () => {
        expect(xml).toContain(`<Command>${STUB}</Command>`);
        // Quotes reach the file escaped, since this is XML; Task Scheduler hands the action the decoded string, which
        // is the command line asserted here whole.
        const escaped = /<Arguments>(.*)<\/Arguments>/.exec(xml)?.[1] ?? "";
        expect(escaped.replaceAll("&quot;", `"`)).toBe(
            `"--log" "${LOG}" "--wait" "--" "/home/dev/.intentic/sync/bin/intentic-sync" "mirror" "--watch"`,
        );
    });

    it("starts at this user's sign-in, as this user, without asking for a password", () => {
        expect(xml).toContain("<LogonTrigger>");
        expect(xml).toContain("<UserId>OMEN\\radar</UserId>");
        // InteractiveToken is the principal that needs no stored credential; RunLevel is what keeps it unelevated.
        expect(xml).toContain("<LogonType>InteractiveToken</LogonType>");
        expect(xml).toContain("<RunLevel>LeastPrivilege</RunLevel>");
    });

    // The failure Task Scheduler itself notices: a non-zero action. Three fast tries, then the watchdog below owns it.
    it("restarts a failed agent on its own", () => {
        expect(xml).toContain("<RestartOnFailure>");
        expect(xml).toContain("<Interval>PT1M</Interval>");
        expect(xml).toContain("<Count>3</Count>");
    });

    // The failure it does NOT notice: an agent killed outright, or one that exited 0 for a reason that has passed.
    // The repetition re-starts the task forever, and IgnoreNew is what makes that a no-op while the agent is healthy
    // rather than a new agent every five minutes.
    it("re-checks forever, and a check while the agent is up does nothing", () => {
        expect(xml).toContain("<Interval>PT5M</Interval>");
        expect(xml).toContain("<StopAtDurationEnd>false</StopAtDurationEnd>");
        expect(xml).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    });

    // A resident agent runs for weeks on a laptop that sleeps, unplugs and locks. Every default that would stop it is
    // turned off here, and PT0S is Task Scheduler's spelling of "no time limit".
    it("is never stopped for running long, being on battery, or the machine being busy", () => {
        expect(xml).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
        expect(xml).toContain("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>");
        expect(xml).toContain("<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>");
        expect(xml).toContain("<StartWhenAvailable>true</StartWhenAvailable>");
        expect(xml).toContain("<StopOnIdleEnd>false</StopOnIdleEnd>");
    });

    // schtasks reads the file as UTF-16 because the declaration says so; a mismatch is rejected with an error that
    // blames the task's values rather than its bytes.
    it("declares the encoding its bytes are written in", () => {
        expect(xml.startsWith(`<?xml version="1.0" encoding="UTF-16"?>`)).toBe(true);
    });

    // Measured against real Task Scheduler, which refused an earlier draft outright:
    //   ERROR: The task XML contains an unexpected node. (43,7):DisallowStartOnRemoteAppSession:
    // A schema-1.2 task may not carry 1.4 nodes, and the refusal is total — every Windows machine would have fallen
    // back to the unsupervised Run key, silently, with only a note in a log nobody reads. Both nodes were the
    // default anyway, so the version stays where every supported Windows parses it.
    it("carries nothing newer than the schema version it declares", () => {
        expect(xml).toContain(`<Task version="1.2"`);
        expect(xml).not.toContain(`UseUnifiedSchedulingEngine`);
        expect(xml).not.toContain(`DisallowStartOnRemoteAppSession`);
    });

    it("deletes exactly the task it creates, or uninstall leaves it resurrecting every five minutes", () => {
        expect(windowsTaskCreateArgs(SPEC, "C:\\Temp\\t.xml")).toEqual(["/create", "/tn", "IntenticSyncMirror", "/xml", "C:\\Temp\\t.xml", "/f"]);
        expect(windowsTaskDeleteArgs(SPEC)).toEqual(["/delete", "/tn", "IntenticSyncMirror", "/f"]);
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

/* Before anyone signs in (2026-10-15): a second task the machine itself starts, so a PC Windows Update restarted at night
   answers before somebody comes to it. Registered only on request, elevated, since Windows refuses both its boot trigger
   and its S4U principal to a process that is not. */
describe("windowsBeforeSignInTaskXml", () => {
    const BOOTABLE: AutostartSpec = { ...SPEC, beforeSignInArgs: ["mirror", "--watch", "--before-sign-in"] };
    const xml = windowsBeforeSignInTaskXml(BOOTABLE, BINARY, STUB, "OMEN\\radar");

    it("starts when the machine does, as this user, with no session and no stored password", () => {
        expect(xml).toContain("<BootTrigger>");
        expect(xml).not.toContain("<LogonTrigger>");
        expect(xml).toContain("<UserId>OMEN\\radar</UserId>");
        expect(xml).toContain("<LogonType>S4U</LogonType>");
        expect(xml).toContain("<RunLevel>LeastPrivilege</RunLevel>");
    });

    it("runs the agent's own before-sign-in start, held open by the stub like the logon task", () => {
        const escaped = /<Arguments>(.*)<\/Arguments>/.exec(xml)?.[1] ?? "";
        expect(escaped.replaceAll("&quot;", `"`)).toBe(
            `"--log" "${LOG}" "--wait" "--" "/home/dev/.intentic/sync/bin/intentic-sync" "mirror" "--watch" "--before-sign-in"`,
        );
    });

    // Both tasks re-check every five minutes; anchored apart, the two never start an agent in the same instant.
    it("keeps its watchdog off the logon task's beat", () => {
        expect(xml).toContain("<StartBoundary>2020-01-01T00:02:30</StartBoundary>");
        expect(windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar")).toContain("<StartBoundary>2020-01-01T00:00:00</StartBoundary>");
        expect(xml).toContain("<Interval>PT5M</Interval>");
        expect(xml).toContain("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>");
    });

    it("lives under its own name, so neither task's repair or removal touches the other", () => {
        expect(beforeSignInTaskName(SPEC)).toBe("IntenticSyncMirrorBeforeSignIn");
        expect(xml).toContain("<URI>\\IntenticSyncMirrorBeforeSignIn</URI>");
    });

    // A held task is compared on who it runs as and what starts it too, so a logon task cannot pass for this one.
    it("reads as different from the logon task", () => {
        expect(windowsTaskDrift(windowsTaskXml(SPEC, BINARY, STUB, "OMEN\\radar"), xml)).toEqual(expect.arrayContaining(["logon", "boot", "logonType"]));
        expect(windowsTaskDrift(xml, xml)).toEqual([]);
    });

    it("is refused for an agent with no such start", () => {
        expect(() => windowsBeforeSignInTaskXml(SPEC, BINARY, STUB, "OMEN\\radar")).toThrow(/no start for before anyone signs in/);
    });
});

describe("elevatedSchtasksScript", () => {
    const script = elevatedSchtasksScript("C:\\Windows\\System32\\schtasks.exe", ["/create", "/tn", "IntenticMachineBeforeSignIn", "/xml", "C:\\Users\\O'Neil\\t.xml", "/f"]);

    // Start-Process -Verb RunAs is what raises the UAC prompt; -Wait -PassThru is what hands schtasks' exit code back.
    it("asks Windows for elevation and answers with schtasks' own exit code", () => {
        expect(script).toContain("-Verb RunAs -Wait -PassThru");
        expect(script).toContain("exit $p.ExitCode");
    });

    // A no to the prompt throws inside PowerShell; ERROR_CANCELLED is how the caller tells it from a failure.
    it("answers a declined prompt as cancelled, not as a failure", () => {
        expect(script).toContain("exit 1223");
    });

    // One command line inside one single-quoted literal: a quote in a user name must not end it.
    it("quotes every argument once, and a quote in a path twice for PowerShell", () => {
        expect(script).toContain(`-ArgumentList '"/create" "/tn" "IntenticMachineBeforeSignIn" "/xml" "C:\\Users\\O''Neil\\t.xml" "/f"'`);
    });
});

describe("fileEntryState", () => {
    const launch = (entry: string): string | undefined => entry.split("\n").find((line) => line.startsWith("Exec="));
    it("tells a missing, current, older and another install's entry apart", () => {
        expect(fileEntryState(undefined, "Exec=a\nX=1", launch)).toBe("missing");
        expect(fileEntryState("Exec=a\nX=1", "Exec=a\nX=1", launch)).toBe("current");
        expect(fileEntryState("Exec=a\nX=0", "Exec=a\nX=1", launch)).toBe("stale");
        expect(fileEntryState("Exec=b\nX=1", "Exec=a\nX=1", launch)).toBe("foreign");
    });
});

describe("windowsRunAddArgs", () => {
    // The stub is a GUI-subsystem binary launched with CREATE_NO_WINDOW: no console flashes at logon, and agent output
    // goes to the log.
    it("starts the FOREGROUND agent through the stub, logging where the spec says", () => {
        expect(windowsRunAddArgs(SPEC, BINARY, STUB)).toEqual([
            "add",
            RUN_KEY,
            "/v",
            "IntenticSyncMirror",
            "/t",
            "REG_SZ",
            "/d",
            `"${STUB}" "--log" "${LOG}" "--" "/home/dev/.intentic/sync/bin/intentic-sync" "mirror" "--watch"`,
            "/f",
        ]);
    });

    it("hands the stub a node invocation whole, entry script and all", () => {
        expect(windowsRunAddArgs(SPEC, NODE, STUB).at(-2)).toBe(
            `"${STUB}" "--log" "${LOG}" "--" "/usr/bin/node" "/opt/intentic/sync/dist/cli.js" "mirror" "--watch"`,
        );
    });

    // No stub (dev checkout, no compiled binary): falls back to the detached command, since a foreground agent without
    // a stub would leave a console window open for the session.
    it("falls back to the detached command when no stub is installed", () => {
        expect(windowsRunAddArgs(SPEC, NODE).at(-2)).toBe('"/usr/bin/node" "/opt/intentic/sync/dist/cli.js" "mirror"');
        expect(windowsRunAddArgs(SPEC, BINARY).at(-2)).toBe('"/home/dev/.intentic/sync/bin/intentic-sync" "mirror"');
        expect(windowsRunAddArgs(SPEC, BINARY).join(" ")).not.toContain("--watch");
    });

    it("deletes exactly the value it adds, or uninstall leaves the agent resurrecting at every login", () => {
        const added = windowsRunAddArgs(SPEC, BINARY, STUB);
        expect(windowsRunDeleteArgs(SPEC)).toEqual(["delete", added[1]!, "/v", added[3]!, "/f"]);
    });
});
