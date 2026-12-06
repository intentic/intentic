import { join } from "node:path";
import { REACH_CHECK as CHECK, REACH_FIXED_BY_AGENT, type ReachCheck, type ReachPlan } from "@intentic/sandbox-contract/schemas/host-reach";
import { virtualDisplayInstallScript } from "./virtual-display.js";
import { windowsFixScripts } from "./windows-fix-script.js";

export interface ReachWork {
    readonly answer: ReachPlan;
    readonly user: readonly string[];
    readonly admin: readonly string[];
    readonly userScript?: string;
    readonly userSid: string | null;
    readonly resultPath: string;
    readonly passwordPath: string;
    readonly kind: "windows" | "linux";
}

const skippedWhy = (check: ReachCheck | undefined): string | undefined => {
    if (check === undefined) {
        return "This check does not apply or is not known to this agent.";
    }
    if (check.state === "ok") {
        return "This setting already keeps the computer reachable.";
    }
    if (check.state === "unknown") {
        return "The current setting could not be read.";
    }
    if (check.fix !== undefined && REACH_FIXED_BY_AGENT.includes(check.fix)) {
        return undefined;
    }
    switch (check.fix) {
        case "service":
            return "Set up the lock screen and admin prompts service in Remote access.";
        case "op":
            return "Use the device agent's start before sign-in action.";
        default:
            return "Change this setting on the computer.";
    }
};

export const buildReachPlan = ({
    id,
    requested,
    checks,
    kind,
    folder,
    userSid = null,
    driver = virtualDisplayInstallScript,
}: {
    readonly id: string;
    readonly requested: readonly string[];
    readonly checks: readonly ReachCheck[];
    readonly kind: ReachWork["kind"];
    readonly folder: string;
    readonly userSid?: string | null;
    readonly driver?: () => string | undefined;
}): ReachWork => {
    const user: string[] = [];
    const admin: string[] = [];
    const skipped: ReachPlan["skipped"] = [];
    let driverScript: string | undefined;
    for (const asked of new Set(requested)) {
        const check = checks.find((candidate) => candidate.id === asked);
        let why = skippedWhy(check);
        if (why === undefined && asked === CHECK.lidScreen) {
            driverScript = driver();
            why = driverScript === undefined ? "This agent has no virtual display installer." : undefined;
        }
        if (
            why === undefined &&
            kind === "windows" &&
            userSid === null &&
            [CHECK.wakeLock, CHECK.lidScreen, CHECK.autoSignIn].some((value) => value === asked)
        ) {
            why = "Someone must sign in to Windows before this setting can be changed.";
        }
        if (why !== undefined) {
            skipped.push({ id: asked, why });
        } else if (check?.fix === "user") {
            user.push(asked);
        } else {
            admin.push(asked);
        }
    }
    const resultPath = join(folder, "result.json");
    const passwordPath = join(folder, "password.dpapi");
    const scripts = kind === "windows" ? windowsFixScripts({ user, admin, userSid, resultPath, passwordPath, driverScript }) : {};
    return {
        answer: {
            plan: id,
            needsPassword: admin.includes(CHECK.autoSignIn),
            skipped,
            ...(scripts.adminCommand === undefined ? {} : { adminCommand: scripts.adminCommand }),
        },
        user,
        admin,
        userSid,
        resultPath,
        passwordPath,
        kind,
        ...(scripts.userScript === undefined ? {} : { userScript: scripts.userScript }),
    };
};
