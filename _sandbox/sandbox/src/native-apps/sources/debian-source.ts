import { readdir, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { download } from "@intentic/base/download";
import type { Services } from "../../composition.js";
import { onDesktopWindows } from "../../desktop/agent-desktop.js";
import { desktopAppPath, sandboxScreenApps } from "../../desktop/screen-apps-place.js";
import { iconDataUrl, launchScreenApp, readEntriesOnDisk, ScreenAppRefusal, screenDataDirs, screenDrawing } from "../../desktop/screen-apps.js";
import { appDeclaration, appSteps, declareApp, declaredAppNames, removeApp } from "../../environment/apps/apps.js";
import { clearDriftCache } from "../../environment/drift.js";
import { approveDraft, proposeDraft } from "../../environment/environment.js";
import { gpuHere } from "../../hosts/gpu/gpu-state.js";
import { committingConfigWrites } from "../../seams/config-commits/config-write-commits.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { holdWork } from "../../seams/restart/work-holds.js";
import { resolveRealWithin } from "../../workspace/files/workspace-files-paths.js";
import { runApt, runCommand } from "../debian/apt.js";
import { APPIMAGE_PLACES } from "../debian/appimage.js";
import { createKeptInstalls } from "../debian/kept-installs.js";
import { liveArchive } from "../debian/archive/archive-load.js";
import { createLinuxApps, type LinuxApps } from "../debian/linux-apps.js";
import { linuxCatalog } from "../debian/linux-catalog.js";
import type { LinuxAppsSystem } from "../debian/linux-system.js";
import { openOnDesktop, readOpenLog } from "../debian/open.js";
import { debField, installedPackages, newerVersion, packageOwners, packagesSinceBirth, processTable, resolveProgram } from "../debian/system.js";
import { desktopQuit } from "../desktop-quit.js";
import { AppRefusal } from "../source.js";

// The `debian` source over this sandbox itself (native-apps/debian/linux-apps.ts holds its logic): apt and dpkg as
// they are, the desktop the agent's desktop tools drive, the owner's screen through screen-apps.ts, and the
// environment's own declaration of an app (environment/apps/apps.ts, as `environment install` files it).

// Debian's names for the processors a sandbox runs on.
const DEBIAN_ARCH: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

const SCREEN_REFUSAL = { cannotDraw: "refused", unknown: "unknown", notBrowser: "invalid", failed: "failed" } as const;

// The owner's Install press is their yes: the steps `environment install` would file are filed and approved at once,
// so a rebuild brings the app back, and the runtime-install ledger marks it asked for. A draft someone wrote by hand
// under the same name is left for the Environment card. Committed here: this runs in the install's job, which no request
// waits for.
export const declareInEnvironment = (services: Services, name: string): Promise<string | undefined> =>
    committingConfigWrites(services, `${name} added to the environment`, () => fileAndApprove(services, name));

const fileAndApprove = async (services: Services, name: string): Promise<string | undefined> => {
    const standing = await appDeclaration(services, name);
    if (standing?.standing === "approved") {
        return undefined;
    }
    if (standing?.standing === "proposed" && !standing.app) {
        return `steps for ${name} someone wrote by hand wait on the Environment card`;
    }
    if (standing === undefined) {
        const filed = await proposeDraft(services, name, appSteps("apt", name));
        if ("problem" in filed) {
            return filed.problem;
        }
    }
    const approved = await approveDraft(services, name);
    if ("problem" in approved) {
        return approved.problem;
    }
    await declareApp(services, "apt", name, undefined);
    services.audit.record({ actor: { kind: "system", reason: "the Apps view's Install" }, action: "environment.approve", target: name });
    return undefined;
};

export const undeclareFromEnvironment = async (services: Services, name: string): Promise<void> => {
    if ((await appDeclaration(services, name))?.app === true) {
        await committingConfigWrites(services, `${name} removed from the environment`, () => removeApp(services, name));
    }
};

// Whether apt's package lists have been read in this container (a fresh one has none until the first apt-get update).
const listsRead = async (): Promise<boolean> =>
    ((await readdir("/var/lib/apt/lists").catch(undefinedIfMissing)) ?? []).some((file) => file.endsWith("_Packages") || file.endsWith("_Packages.lz4"));

const debianSystem = (services: Services): LinuxAppsSystem => {
    const screen = () => sandboxScreenApps();
    const dataDirs = () => screenDataDirs();
    return {
        apt: runApt,
        command: runCommand,
        download,
        arch: DEBIAN_ARCH[process.arch] ?? process.arch,
        publish: () => {
            publishRuntimeChange("apps");
        },
        entries: async () => {
            const dirs = dataDirs();
            const read = await readEntriesOnDisk({ dataDirs: dirs, path: desktopAppPath() });
            return Promise.all(read.map(async (app) => ({ ...app, icon: await iconDataUrl(app.entry.icon, dirs) })));
        },
        owners: packageOwners,
        packages: installedPackages,
        debField,
        newer: newerVersion,
        sinceBirth: packagesSinceBirth,
        processes: () => processTable(),
        resolveProgram: (command) => resolveProgram(command),
        listsRead,
        gpu: () => gpuHere(),
        drawing: async () => (await screenDrawing(screen().socket)).drawing,
        openOnDesktop,
        quit: desktopQuit,
        openOnScreen: async (entryId, options) => {
            try {
                return await launchScreenApp(screen(), entryId, options);
            } catch (error) {
                if (error instanceof ScreenAppRefusal) {
                    throw new AppRefusal(SCREEN_REFUSAL[error.kind], error.message);
                }
                throw error;
            }
        },
        notOnScreen: (app, reason) => services.logger.warn({ app, reason }, "apps: an app would not start on this computer's screen, and opens in a tab instead"),
        openLog: readOpenLog,
        declarations: {
            declared: () => declaredAppNames(services),
            declare: async (name) => {
                const problem = await declareInEnvironment(services, name);
                clearDriftCache();
                return problem;
            },
            undeclare: async (name) => {
                await undeclareFromEnvironment(services, name);
                clearDriftCache();
            },
        },
        kept: createKeptInstalls(services.config.historyRoot),
        hold: (label) => holdWork("Apps", label),
        workspaceFile: async (path) => {
            const found = await resolveRealWithin(services.workspace.root, path);
            const info = found === undefined ? undefined : await stat(found.real).catch(undefinedIfMissing);
            return found !== undefined && info?.isFile() === true ? found.real : undefined;
        },
        appImages: APPIMAGE_PLACES,
        onWindows: onDesktopWindows,
    };
};

const sources = new WeakMap<Services, LinuxApps>();

/** The `debian` source: this sandbox's own Linux apps, installed with apt and declared in its environment. One for the
 *  daemon, so what the Apps view presses and what a copy installs wait in the same line. */
export const debianSourceOf = (services: Services): LinuxApps => {
    const made = sources.get(services) ?? createLinuxApps(debianSystem(services), linuxCatalog(), liveArchive());
    sources.set(services, made);
    return made;
};

/** Puts back, behind everything else a start does, the apps installed from a file that this container lacks. */
export const restoreFileApps = (services: Services): Promise<void> =>
    debianSourceOf(services).restore({
        say: (problem) => services.logger.warn({ problem }, "apps: an app installed from a file is not back in this container"),
        wait: (ms) => delay(ms, undefined, { ref: false }),
    });
