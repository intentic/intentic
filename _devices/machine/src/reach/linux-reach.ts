import { access, readFile } from "node:fs/promises";
import { runBounded } from "@intentic/base/process";
import { takeSessionDisplay } from "@intentic/local-agent";
import { REACH_CHECK as CHECK, type HostReach, type ReachCheck } from "@intentic/sandbox-contract/schemas/host-reach";
import { cannotSuspend, linuxFindings, MASK_COMMAND, type LinuxPowerReading, SUSPENDS } from "../power/linux.js";

const SCREENSAVER = "org.gnome.desktop.screensaver";
const LOCK = "lock-enabled";
const TIMEOUT_MS = 5_000;
const LID_COMMAND =
    "sudo install -d /etc/systemd/logind.conf.d && printf '[Login]\\nHandleLidSwitchExternalPower=ignore\\n' | sudo tee /etc/systemd/logind.conf.d/90-intentic-lid.conf";
const GDM_FILES = ["/etc/gdm3/custom.conf", "/etc/gdm/custom.conf", "/etc/gdm3/daemon.conf"] as const;

interface GdmReading {
    readonly file: string;
    readonly enabled: boolean | undefined;
}

interface LinuxReachReading {
    readonly power: LinuxPowerReading;
    readonly gnomeLock?: { readonly enabled: boolean | undefined; readonly writable: boolean | undefined };
    readonly gdm?: GdmReading;
}

export const gdmAutoSignIn = (text: string): boolean => {
    let daemon = false;
    let enabled = false;
    for (const line of text.split(/\r?\n/u)) {
        const section = /^\s*\[([^\]]+)\]\s*$/u.exec(line)?.[1];
        if (section !== undefined) {
            daemon = section === "daemon";
        } else if (daemon) {
            const value = /^\s*AutomaticLoginEnable\s*=\s*(.*?)\s*$/u.exec(line)?.[1];
            if (value !== undefined) {
                enabled = value === "true";
            }
        }
    }
    return enabled;
};

const sleepCheck = (power: LinuxPowerReading): ReachCheck => {
    const finding = linuxFindings({ ...power, lid: false }).findings[0];
    if (finding !== undefined && !cannotSuspend(power.sleepTargets)) {
        return {
            id: CHECK.sleep,
            state: "risk",
            impact: "offline",
            fix: "manual",
            command: MASK_COMMAND,
            text: finding.text,
            ...(finding.afterSeconds === undefined ? {} : { afterSeconds: finding.afterSeconds }),
        };
    }
    return power.sleepTargets.length === 0 || (!cannotSuspend(power.sleepTargets) && power.idleAction === undefined && power.gnome === undefined)
        ? { id: CHECK.sleep, state: "unknown", text: "Linux did not report whether it suspends after being idle." }
        : { id: CHECK.sleep, state: "ok", text: "Linux has no active idle-suspend timer on mains power." };
};

const lidCheck = (power: LinuxPowerReading): ReachCheck[] => {
    if (power.acpiLid !== true) {
        return [];
    }
    const action = power.lidAction;
    if (action === undefined) {
        return [{ id: CHECK.lid, state: "unknown", text: "logind did not report what happens when the lid closes." }];
    }
    if ((SUSPENDS.has(action) && !cannotSuspend(power.sleepTargets)) || ["poweroff", "halt", "reboot", "kexec"].includes(action)) {
        return [
            {
                id: CHECK.lid,
                state: "risk",
                impact: "offline",
                fix: "manual",
                value: action,
                command: LID_COMMAND,
                text: "logind interrupts access when the lid closes on mains power. The drop-in takes effect when logind next starts.",
            },
        ];
    }
    return [{ id: CHECK.lid, state: "ok", text: "Closing the lid leaves Linux running on mains power." }];
};

const lockCheck = (reading: NonNullable<LinuxReachReading["gnomeLock"]>): ReachCheck => {
    if (reading.enabled === undefined) {
        return { id: CHECK.wakeLock, state: "unknown", text: "GNOME did not report its screen lock setting." };
    }
    if (!reading.enabled) {
        return { id: CHECK.wakeLock, state: "ok", text: "GNOME's screen lock is off." };
    }
    return reading.writable === true
        ? { id: CHECK.wakeLock, state: "risk", impact: "locked", fix: "user", text: "GNOME locks the screen after it goes idle." }
        : {
              id: CHECK.wakeLock,
              state: "risk",
              impact: "locked",
              fix: "manual",
              text: "GNOME's screen lock is on and the setting could not be changed from this session.",
          };
};

const gdmCheck = ({ enabled, file }: GdmReading): ReachCheck => {
    if (enabled === undefined) {
        return { id: CHECK.autoSignIn, state: "unknown", text: "The agent could not read GDM's automatic sign-in setting." };
    }
    if (enabled) {
        return { id: CHECK.autoSignIn, state: "ok", text: "GDM is configured to sign in automatically." };
    }
    return {
        id: CHECK.autoSignIn,
        state: "risk",
        impact: "locked",
        fix: "manual",
        command: `sudoedit ${file}`,
        text: "GDM waits at sign-in after a restart. In the [daemon] section, set AutomaticLoginEnable=true and AutomaticLogin to the desktop user's name.",
        note: "Anyone who opens this computer after a restart can use it.",
    };
};

export const linuxReachFindings = ({ power, gnomeLock, gdm }: LinuxReachReading): HostReach => ({
    at: power.at,
    checks: [
        sleepCheck(power),
        ...lidCheck(power),
        ...(gnomeLock === undefined ? [] : [lockCheck(gnomeLock)]),
        ...(gdm === undefined ? [] : [gdmCheck(gdm)]),
    ],
});

const gsettings = async (args: readonly string[]): Promise<string | undefined> => {
    const result = await runBounded("gsettings", args, { timeoutMs: TIMEOUT_MS });
    return result.exitCode === 0 ? result.stdout.text.trim() : undefined;
};

const lockValue = (stdout: string | undefined): boolean | undefined => (stdout === "true" ? true : stdout === "false" ? false : undefined);

const readGnomeLock = async (): Promise<LinuxReachReading["gnomeLock"]> => {
    takeSessionDisplay();
    const schemas = await gsettings(["list-schemas"]);
    if (schemas?.split(/\r?\n/u).includes(SCREENSAVER) !== true) {
        return undefined;
    }
    const [enabled, writable] = await Promise.all([gsettings(["get", SCREENSAVER, LOCK]), gsettings(["writable", SCREENSAVER, LOCK])]);
    return { enabled: lockValue(enabled), writable: lockValue(writable) };
};

const exists = async (path: string): Promise<boolean> =>
    await access(path).then(
        () => true,
        () => false,
    );

const readGdm = async (): Promise<GdmReading | undefined> => {
    for (const file of GDM_FILES) {
        try {
            return { file, enabled: gdmAutoSignIn(await readFile(file, "utf8")) };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                return { file, enabled: undefined };
            }
        }
    }
    if (await exists("/usr/sbin/gdm3")) {
        return { file: GDM_FILES[0], enabled: false };
    }
    return (await exists("/usr/sbin/gdm")) ? { file: GDM_FILES[1], enabled: false } : undefined;
};

export const readLinuxReach = async (power: LinuxPowerReading): Promise<HostReach> => {
    const [gnomeLock, gdm] = await Promise.all([readGnomeLock(), readGdm()]);
    return linuxReachFindings({ power, ...(gnomeLock === undefined ? {} : { gnomeLock }), ...(gdm === undefined ? {} : { gdm }) });
};

export const turnOffGnomeLock = async (): Promise<boolean> => {
    takeSessionDisplay();
    return (await gsettings(["set", SCREENSAVER, LOCK, "false"])) !== undefined && (await gsettings(["get", SCREENSAVER, LOCK])) === "false";
};
