import { homedir } from "node:os";
import { join } from "node:path";
import { DEVICE_FEATURE_LIVE_APPLY, DEVICE_FEATURE_LIVE_APPLY_PACKAGES, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { iconDataUrl, screenDataDirs } from "../../desktop/screen-apps.js";
import { appDeclaration, declaredAppNames, removeApp } from "../../environment/apps/apps.js";
import { approveDraft, proposeDraft } from "../../environment/environment.js";
import { hostRunningSelf } from "../../hosts/self-host.js";
import { repackDeb } from "../../native-apps/debian/repack.js";
import { newerVersion, resolveProgram } from "../../native-apps/debian/system.js";
import { debianSourceOf } from "../../native-apps/sources/debian-source.js";
import { committingConfigWrites } from "../../seams/config-commits/config-write-commits.js";
import type { CopyKind } from "../kind.js";
import { appKind, packingRoom } from "./app-kind.js";
import { type AppSteps, linuxApps, LinuxBeforeSchema } from "./apps/linux-apps.js";
import { windowsApps, WindowsBeforeSchema } from "./apps/windows-apps.js";
import { BrowserBeforeSchema, browserKind } from "./browser-kind.js";
import { accountCards } from "./browsers/account-cards.js";
import { takeFromWindow } from "./browsers/profile-window.js";
import { keptAs } from "./kept.js";

// The steps somebody wrote for an app in the environment, under one of its names; the ones `environment install` writes are
// written again by installing it by name.
const stepsOf = async (services: Services, names: readonly string[]): Promise<AppSteps | undefined> => {
    for (const name of names) {
        const found = await appDeclaration(services, name);
        if (found?.standing === "approved" && !found.app) {
            return { name, steps: found.steps };
        }
    }
    return undefined;
};

// The other sandbox's owner approved these very steps there. Pressing Copy where the page says the app adds them is their yes
// here, as an Install press is; without that they wait on the Environment card like anyone's.
const keepSteps = async (services: Services, { name, steps }: AppSteps, yes: boolean): Promise<string | undefined> => {
    if ((await appDeclaration(services, name)) !== undefined) {
        return undefined;
    }
    const filed = await proposeDraft(services, name, steps);
    if ("problem" in filed || !yes) {
        return "problem" in filed ? filed.problem : undefined;
    }
    const approved = await approveDraft(services, name);
    if ("problem" in approved) {
        return approved.problem;
    }
    services.audit.record({ actor: { kind: "system", reason: "an app copied from another sandbox" }, action: "environment.approve", target: name });
    return undefined;
};

// A device that applies a build to the running sandbox, and is too old to add what was installed meanwhile to the build's
// list of packages. One that cannot be asked applies nothing either.
const buildDropsPackages = async (services: Services): Promise<boolean> => {
    const host = await hostRunningSelf(services).catch(() => undefined);
    const facts = host === undefined ? undefined : services.hostHub.state(host).facts;
    return deviceSupports(facts, DEVICE_FEATURE_LIVE_APPLY) && !deviceSupports(facts, DEVICE_FEATURE_LIVE_APPLY_PACKAGES);
};

// The extension's name in its manifest.
const WINDOWS_APPS = "windows-apps";

/** Programs and browsers, with their sign-ins. */
export const appKinds = (services: Services): readonly CopyKind[] => {
    const { workspaceRoot, historyRoot } = services.config;
    const packing = packingRoom(join(historyRoot, "copies/packing"));
    return [
        appKind(
            [
                windowsApps({
                    workspaceRoot,
                    runs: async () =>
                        (await installedExtensions(services)).some(({ manifest }) => manifest.name === WINDOWS_APPS) &&
                        (await resolveProgram("wine")) !== undefined,
                    iconUrl: async (path) => await iconDataUrl(path, screenDataDirs()),
                    kept: keptAs(services, WindowsBeforeSchema),
                }),
                linuxApps({
                    places: { home: homedir(), historyRoot },
                    workspaceRoot,
                    linux: debianSourceOf(services),
                    declared: async () => await declaredAppNames(services),
                    steps: {
                        of: async (names) => await stepsOf(services, names),
                        keep: async (steps, approved) =>
                            await committingConfigWrites(services, `${steps.name} added to the environment`, () => keepSteps(services, steps, approved)),
                        drop: async (name) => await committingConfigWrites(services, `${name} removed from the environment`, () => removeApp(services, name)),
                    },
                    repack: repackDeb,
                    newer: newerVersion,
                    buildDropsPackages: async () => await buildDropsPackages(services),
                    kept: keptAs(services, LinuxBeforeSchema),
                }),
            ],
            packing,
        ),
        browserKind({
            workspaceRoot,
            packing,
            cards: accountCards(services),
            take: async (owner) => await takeFromWindow(workspaceRoot, owner),
            kept: keptAs(services, BrowserBeforeSchema),
        }),
    ];
};
