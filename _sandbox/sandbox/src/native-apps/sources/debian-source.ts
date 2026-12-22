import { readdir, stat } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { readTextIfExists } from "@intentic/base/fs";
import { newConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Services } from "../../composition.js";
import { onDesktopWindows } from "../../desktop/agent-desktop.js";
import { sandboxScreenApps } from "../../desktop/screen-apps-place.js";
import { iconDataUrl, launchScreenApp, readEntriesOnDisk, ScreenAppRefusal, screenDataDirs, screenDrawing } from "../../desktop/screen-apps.js";
import { appDeclaration, appSteps, declareApp, declaredAppNames, removeApp } from "../../environment/apps/apps.js";
import { clearDriftCache } from "../../environment/drift.js";
import { approveDraft, proposeDraft } from "../../environment/environment.js";
import { gpuHere } from "../../hosts/gpu/gpu-state.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { resolveRealWithin } from "../../workspace/files/workspace-files-paths.js";
import { runApt, runCommand } from "../debian/apt.js";
import { APPIMAGE_PLACES } from "../debian/appimage.js";
import { createLinuxApps, type LinuxApps } from "../debian/linux-apps.js";
import type { LinuxAppsSystem } from "../debian/linux-system.js";
import { openLogPath, openOnDesktop } from "../debian/open.js";
import { debField, installedPackages, packageOwners, packagesSinceBirth, processTable, resolveProgram } from "../debian/system.js";
import { desktopQuit } from "../desktop-quit.js";
import { AppRefusal } from "../source.js";

// The `debian` source over this sandbox itself (native-apps/debian/linux-apps.ts holds its logic): apt and dpkg as
// they are, the desktop the agent's desktop tools drive, the owner's screen through screen-apps.ts, the environment's
// own declaration of an app (environment/apps/apps.ts, as `environment install` files it), and a conversation started
// the way the daemon starts its own turns.

const SCREEN_REFUSAL = { cannotDraw: "refused", unknown: "unknown", notBrowser: "invalid", failed: "failed" } as const;

// The owner's Install press is their yes: the steps `environment install` would file are filed and approved at once,
// so a rebuild brings the app back, and the runtime-install ledger marks it asked for. A draft someone wrote by hand
// under the same name is left for the Environment card.
export const declareInEnvironment = async (services: Services, name: string): Promise<string | undefined> => {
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
        await removeApp(services, name);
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
        publish: () => {
            publishRuntimeChange("apps");
        },
        entries: async () => {
            const dirs = dataDirs();
            const read = await readEntriesOnDisk({ dataDirs: dirs, path: process.env["PATH"] ?? "" });
            return Promise.all(read.map(async (app) => ({ ...app, icon: await iconDataUrl(app.entry.icon, dirs) })));
        },
        owners: packageOwners,
        packages: installedPackages,
        debField,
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
        openLog: async (name) => (await readTextIfExists(openLogPath(name))) ?? "",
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
        startAgent: async (prompt, title) => {
            const conversationId = newConversationId();
            const started = await services.turns.start({ prompt, conversationId, isolated: true, title });
            if (started === "busy" || started === "archived") {
                throw new AppRefusal("failed", "The agent could not be started: its conversation is busy or archived.");
            }
            return conversationId;
        },
        workspaceFile: async (path) => {
            const found = await resolveRealWithin(services.workspace.root, path);
            const info = found === undefined ? undefined : await stat(found.real).catch(undefinedIfMissing);
            return found !== undefined && info?.isFile() === true ? found.real : undefined;
        },
        appImages: APPIMAGE_PLACES,
        onWindows: onDesktopWindows,
    };
};

/** The `debian` source: this sandbox's own Linux apps, installed with apt and declared in its environment. */
export const createDebianSource = (services: Services): LinuxApps => createLinuxApps(debianSystem(services));
