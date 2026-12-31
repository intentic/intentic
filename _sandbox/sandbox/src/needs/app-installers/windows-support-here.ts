import { sleep } from "@intentic/base/async";
import { extensionIdOf } from "@intentic/extension-manifest";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";
import { composeEnvironment } from "../../environment/overlay.js";
import { knownRebuildWaiter } from "../../environment/rebuild-waiter.js";
import { switchExtension } from "../../extensions/extension-switch.js";
import { installFromRegistry } from "../../hub/registry-install.js";
import { resolveProgram } from "../../native-apps/debian/system.js";
import { createWindowsSupport, WINDOWS_APPS, type WindowsSupport } from "../../native-apps/files/windows-support.js";
import type { AppSource } from "../../native-apps/source.js";
import { createExtensionSources } from "../../native-apps/sources/extension-sources.js";
import { addsWithoutRestart, applyWithoutRestart, restartWhenQuiet } from "../rebuild-unasked.js";

// Windows support over this sandbox itself (native-apps/files/windows-support.ts holds the order of it): the extension from the
// official registry, its steps into the image, and the restart where they need one.

// The id the Extensions page gives it, so either way of adding it is the same one connection.
const CONNECTION_ID = "intentic-windows-apps";

// The extension answers its state, and says of none of its apps that the image still lacks its part.
const sourceAnswers = async (source: AppSource | undefined): Promise<boolean> => {
    if (source === undefined) {
        return false;
    }
    // a backend still starting answers with a refusal, which is only "not yet"
    const state = await source.state([{ place: SANDBOX_PLACE, label: "Sandbox", os: "linux", online: true }]).catch(() => undefined);
    return state !== undefined && state.fits.every((fit) => fit.lift?.kind !== "environment");
};

export const windowsSupportHere = (services: Services): WindowsSupport => {
    const found = async () => (await installedExtensions(services)).find(({ manifest }) => extensionIdOf(manifest) === WINDOWS_APPS);
    return createWindowsSupport({
        extension: async () => {
            const extension = await found();
            return extension === undefined ? "missing" : extension.enabled ? "on" : "off";
        },
        addExtension: async () => {
            const extension = await found();
            await (extension === undefined ? installFromRegistry(services, WINDOWS_APPS, CONNECTION_ID) : switchExtension(services, extension, true));
        },
        wine: async () => (await resolveProgram("wine")) !== undefined,
        live: () => addsWithoutRestart(services),
        putIn: async (signal) => {
            const composed = await composeEnvironment(services);
            if (composed === undefined) {
                return "this sandbox's environment does not take its steps";
            }
            await applyWithoutRestart(services, composed.hash, signal);
            const wait = knownRebuildWaiter(services)?.state();
            return wait?.hash === composed.hash && wait.phase === "failed" ? (wait.message ?? "the computer this sandbox runs on could not put it in") : undefined;
        },
        restart: async (askedBy) => {
            const composed = await composeEnvironment(services);
            return composed !== undefined && (await restartWhenQuiet(services, composed.hash, askedBy));
        },
        answers: async () => await sourceAnswers((await createExtensionSources(services)).find(({ id }) => id === WINDOWS_APPS)),
        wait: (ms) => sleep(ms, { unref: true }),
    });
};
