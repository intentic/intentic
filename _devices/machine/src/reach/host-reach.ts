import { errorMessage } from "@intentic/base/errors";
import { REACH_CHECK as CHECK, type HostReach } from "@intentic/sandbox-contract/schemas/host-reach";
import { machineRemotedService, type ServiceLink } from "../device/remote/remoted-service.js";
import { thisSide } from "../environments/wsl.js";
import { createPowerWatch, type PowerHere, powerStampTime, readPowerHere } from "../power/host-power.js";
import { readLinuxReach } from "./linux-reach.js";
import { windowsReachFindings } from "./windows-reach-findings.js";

interface HostSettings {
    readonly here: PowerHere;
    readonly reach?: HostReach;
}

export const ownsReachSettings = async (): Promise<boolean> => {
    const side = await thisSide();
    return side === "windows" || (side === "native" && process.platform === "linux");
};

let idleLockManaged = false;
const withIdleLockPolicy = (reach: HostReach): HostReach => ({
    ...reach,
    checks: reach.checks.map((check) =>
        check.id === CHECK.idleLock && check.state === "risk"
            ? { ...check, fix: "manual", text: `${check.text} Change the Windows policy to turn it off.` }
            : check,
    ),
});
export const markIdleLockManaged = (reach: HostReach): HostReach => {
    idleLockManaged = true;
    forgetHostSettings();
    return withIdleLockPolicy(reach);
};

export const readHostSettings = async (link: ServiceLink): Promise<HostSettings> => {
    const service =
        process.platform === "win32"
            ? machineRemotedService()
                  .run("status", link)
                  .catch((error: unknown) => {
                      link.log(`Could not read the lock screen service status: ${errorMessage(error).split("\n")[0] ?? ""}`);
                      return undefined;
                  })
            : undefined;
    const here = await readPowerHere(true);
    switch (here.kind) {
        case "windows": {
            const reach = windowsReachFindings(here.reading, here.restart, await service);
            if (here.reading.reach?.settings.inactivitySeconds === 0) {
                idleLockManaged = false;
            }
            return { here, reach: idleLockManaged ? withIdleLockPolicy(reach) : reach };
        }
        case "linux":
            return { here, reach: await readLinuxReach(here.reading) };
        default:
            return { here };
    }
};

const watch = createPowerWatch({
    read: async (log) => await readHostSettings({ sandboxUrl: "", log }),
    changedAt: powerStampTime,
    settingsName: "power and reachability settings",
});

export const hostSettingsFacts = watch.current;

export const forgetHostSettings = (): void => watch.forget();

export const freshHostSettings = async (link: ServiceLink): Promise<HostSettings | undefined> => {
    watch.forget();
    return await watch.current(link.log, true);
};
