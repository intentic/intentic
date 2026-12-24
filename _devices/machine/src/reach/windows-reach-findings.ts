import type { RemoteServiceResult } from "@intentic/sandbox-contract/schemas/device-remote";
import { REACH_CHECK as CHECK, type HostReach, type ReachCheck } from "@intentic/sandbox-contract/schemas/host-reach";
import type { RestartReading } from "../power/windows-findings.js";
import type { WindowsPowerReading } from "../power/windows-reading.js";
import { durationWords } from "../power/words.js";
import { MTT_HARDWARE_ID, VIRTUAL_DISPLAY_HARDWARE_IDS, virtualDisplaySettings } from "./virtual-display.js";

const NEVER_LOCK = 0xff_ff_ff_ff;
const AUTO_SIGN_IN_NOTE = "Anyone who opens this computer after a restart can use it.";
const AUTO_SIGN_IN_RISK =
    "After a restart, including one from Windows Update, Windows waits at sign-in. A remote screen is unavailable until someone signs in.";

const ok = (id: string, text: string): ReachCheck => ({ id, state: "ok", text });
const unknown = (id: string, text: string): ReachCheck => ({ id, state: "unknown", text });
const risk = (id: string, impact: NonNullable<ReachCheck["impact"]>, fix: NonNullable<ReachCheck["fix"]>, text: string): ReachCheck => ({
    id,
    state: "risk",
    impact,
    fix,
    text,
});

const shortest = (seconds: readonly number[]): number | undefined => seconds.toSorted((a, b) => a - b)[0];

const sleep = (reading: WindowsPowerReading): ReachCheck => {
    const timers = reading.plans.flatMap(({ settings }) => [settings.standbyIdle?.ac, settings.hibernateIdle?.ac]);
    const afterSeconds = shortest(timers.filter((value): value is number => value !== undefined && value > 0));
    if (afterSeconds !== undefined) {
        const value = `after ${durationWords(afterSeconds)}`;
        return {
            ...risk(CHECK.sleep, "offline", "user", `On mains power, a power plan sleeps or hibernates ${value} without input.`),
            value,
            afterSeconds,
        };
    }
    return reading.plans.length === 0 || reading.plans.some(({ settings }) => settings.standbyIdle === null || settings.hibernateIdle === null)
        ? unknown(CHECK.sleep, "Windows did not report the sleep timers for every power plan.")
        : ok(CHECK.sleep, "The power plans keep this computer awake on mains power.");
};

const lidAction = (reading: WindowsPowerReading): ReachCheck[] => {
    if (reading.lid === false) {
        return [];
    }
    if (reading.lid === undefined) {
        return [unknown(CHECK.lid, "Windows did not say whether this computer has a lid.")];
    }
    const actions = reading.plans.map(({ settings }) => settings.lidAction?.ac);
    if (actions.some((action) => action !== undefined && action !== 0)) {
        return [risk(CHECK.lid, "offline", "user", "A power plan suspends or shuts down this computer when its lid closes on mains power.")];
    }
    return [
        actions.length === 0 || actions.includes(undefined)
            ? unknown(CHECK.lid, "Windows did not report the lid action for every power plan.")
            : ok(CHECK.lid, "Closing the lid leaves this computer running on mains power."),
    ];
};

const lidScreen = ({ lid, battery, reach }: WindowsPowerReading): ReachCheck => {
    const ids = reach?.settings.displayHardwareIds;
    const active = reach?.settings.activeDisplays;
    if (lid === true || battery === true) {
        if (ids?.some((id) => VIRTUAL_DISPLAY_HARDWARE_IDS.includes(id.toLowerCase())) === true) {
            return ok(CHECK.lidScreen, "A virtual display is available when the physical screen is disconnected.");
        }
        return ids == null
            ? unknown(CHECK.lidScreen, "Windows did not report which display adapters are present.")
            : risk(CHECK.lidScreen, "screen", "driver", "Closing the lid can leave Windows without a display for the remote screen.");
    }
    if (active == null) {
        return unknown(CHECK.lidScreen, "Windows did not report whether a display is active.");
    }
    return active === 0
        ? risk(CHECK.lidScreen, "screen", "driver", "Windows has no active display for the remote screen.")
        : ok(CHECK.lidScreen, "Windows has an active display.");
};

// Only for a display this agent set up: how another one treats the pointer is its owner's choice.
const screenPointer = ({ reach }: WindowsPowerReading): ReachCheck[] => {
    const settings = reach?.settings.virtualDisplaySettings;
    if (settings == null || reach?.settings.displayHardwareIds?.some((id) => id.toLowerCase() === MTT_HARDWARE_ID) !== true) {
        return [];
    }
    switch (virtualDisplaySettings(settings)) {
        case "current":
            return [ok(CHECK.screenPointer, "The virtual display leaves the mouse pointer out of its picture.")];
        case "earlier":
            return [
                {
                    id: CHECK.screenPointer,
                    state: "risk",
                    fix: "admin",
                    text: "The virtual display paints the mouse pointer into its picture, so a remote screen shows two.",
                },
            ];
        case undefined:
            return [];
    }
};

const wakeLock = (reading: WindowsPowerReading): ReachCheck => {
    const desktop = reading.reach?.settings.desktop;
    const plans = reading.reach?.plans ?? [];
    const delay = (desktop?.delayLockInterval ?? 0) >>> 0;
    if (desktop != null && delay === NEVER_LOCK) {
        return ok(CHECK.wakeLock, "Windows is set to keep the session unlocked after the display turns off.");
    }
    const locks = plans.filter((plan) => plan.consoleLock?.ac === 1);
    if (locks.length > 0 && desktop != null) {
        const afterSeconds = shortest(locks.flatMap(({ videoIdle }) => (videoIdle === null || videoIdle.ac === 0 ? [] : [videoIdle.ac + delay])));
        const when = afterSeconds === undefined ? "" : ` It can lock after ${durationWords(afterSeconds)} without input on mains power.`;
        const value = afterSeconds === undefined ? {} : { afterSeconds, value: `after ${durationWords(afterSeconds)}` };
        return { ...risk(CHECK.wakeLock, "locked", "admin", `A power plan requires sign-in after the display turns off.${when}`), ...value };
    }
    return desktop == null || plans.length === 0 || plans.some((plan) => plan.consoleLock === null)
        ? unknown(CHECK.wakeLock, "Windows did not report when display-off sign-in is required.")
        : ok(CHECK.wakeLock, "The power plans let the display wake without requiring sign-in on mains power.");
};

const idleLock = (seconds: number | null | undefined): ReachCheck => {
    if (seconds == null) {
        return unknown(CHECK.idleLock, "Windows did not report the machine inactivity limit.");
    }
    if (seconds <= 0) {
        return ok(CHECK.idleLock, "Windows has no machine inactivity limit.");
    }
    const value = `after ${durationWords(seconds)}`;
    return {
        ...risk(CHECK.idleLock, "locked", "admin", `The machine inactivity limit locks Windows ${value} without input.`),
        afterSeconds: seconds,
        value,
    };
};

const screenSaverLock = ({ reach }: WindowsPowerReading): ReachCheck => {
    const user = reach?.settings.desktop;
    const policy = reach?.settings.desktopPolicy;
    if (user == null || policy == null) {
        return unknown(CHECK.screenSaverLock, "Windows did not report the screen saver settings.");
    }
    const timeout = Number(policy.timeout ?? user.timeout);
    const executable = policy.executable ?? user.executable;
    if (
        (policy.active ?? user.active) !== "1" ||
        (policy.secure ?? user.secure) !== "1" ||
        !executable ||
        !Number.isSafeInteger(timeout) ||
        timeout <= 0
    ) {
        return ok(CHECK.screenSaverLock, "The screen saver is not configured to lock the session.");
    }
    const fix = policy.secure === "1" ? "manual" : "user";
    const policyText = fix === "manual" ? " A Windows policy requires the lock." : "";
    const value = `after ${durationWords(timeout)}`;
    return {
        ...risk(CHECK.screenSaverLock, "locked", fix, `The screen saver locks the session ${value} without input.${policyText}`),
        afterSeconds: timeout,
        value,
    };
};

const dynamicLock = (enabled: boolean | null | undefined): ReachCheck =>
    enabled == null
        ? unknown(CHECK.dynamicLock, "Windows did not report the Dynamic Lock setting.")
        : enabled
          ? risk(CHECK.dynamicLock, "locked", "user", "Dynamic Lock locks Windows when the paired phone goes out of range.")
          : ok(CHECK.dynamicLock, "Dynamic Lock is off.");

const serviceCheck = (service: RemoteServiceResult | undefined): ReachCheck => {
    if (service?.supported !== true || service.error !== undefined) {
        return unknown(CHECK.lockScreenService, "The status of the service for the lock screen, UAC prompts and Ctrl+Alt+Del is unavailable.");
    }
    if (service.installed && service.state === "running" && !service.outOfDate) {
        return ok(CHECK.lockScreenService, "The service for the lock screen, UAC prompts and Ctrl+Alt+Del is running and up to date.");
    }
    const state = !service.installed ? "not installed" : service.outOfDate ? "out of date" : "stopped";
    return risk(CHECK.lockScreenService, "locked", "service", `The service for the lock screen, UAC prompts and Ctrl+Alt+Del is ${state}.`);
};

const helloOnly = (version: number | null | undefined): ReachCheck =>
    version == null
        ? unknown(CHECK.helloOnly, "Windows did not report the Windows Hello sign-in requirement.")
        : version === 2
          ? risk(
                CHECK.helloOnly,
                "locked",
                "admin",
                "Windows Hello-only sign-in is on. Windows hides the password option and cannot sign in automatically.",
            )
          : ok(CHECK.helloOnly, "Windows allows a password at sign-in.");

const autoSignIn = ({ reach }: WindowsPowerReading): ReachCheck => {
    const settings = reach?.settings;
    if (settings?.autoLogon == null) {
        return unknown(CHECK.autoSignIn, "Windows did not report whether automatic sign-in is configured.");
    }
    if (settings.autoLogon && settings.helloVersion !== 2) {
        if (settings.hasDefaultUser == null || (settings.hasDefaultUser && settings.helloVersion === null)) {
            return unknown(CHECK.autoSignIn, "Windows did not report all settings that control automatic sign-in.");
        }
        if (settings.hasDefaultUser) {
            return ok(CHECK.autoSignIn, "Windows is configured to sign in automatically after a restart.");
        }
    }
    const reason = settings.autoLogon && settings.helloVersion === 2 ? " Windows Hello-only sign-in blocks the automatic sign-in setting." : "";
    return { ...risk(CHECK.autoSignIn, "locked", "password", AUTO_SIGN_IN_RISK + reason), note: AUTO_SIGN_IN_NOTE };
};

const bootTask = (beforeSignIn: RestartReading["beforeSignIn"]): ReachCheck => {
    if (beforeSignIn === undefined || beforeSignIn === "unknown") {
        return unknown(CHECK.beforeSignIn, "The agent could not determine whether its boot task is set up.");
    }
    return beforeSignIn === "on"
        ? ok(CHECK.beforeSignIn, "The device agent starts with Windows before anyone signs in.")
        : { ...risk(CHECK.beforeSignIn, "offline", "op", "The device agent waits for someone to sign in after a restart."), op: "before-sign-in" };
};

export const windowsReachFindings = (
    reading: WindowsPowerReading,
    restart: RestartReading | undefined,
    service: RemoteServiceResult | undefined,
): HostReach => ({
    at: reading.at,
    checks: [
        sleep(reading),
        ...lidAction(reading),
        lidScreen(reading),
        ...screenPointer(reading),
        wakeLock(reading),
        idleLock(reading.reach?.settings.inactivitySeconds),
        screenSaverLock(reading),
        dynamicLock(reading.reach?.settings.dynamicLock),
        serviceCheck(service),
        autoSignIn(reading),
        helloOnly(reading.reach?.settings.helloVersion),
        bootTask(restart?.beforeSignIn),
    ],
});
