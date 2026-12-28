import { extensionIdOf } from "@intentic/extension-manifest";
import { writeExtensionEnablement } from "../capabilities/extension-inventory/extension-enablement.js";
import type { InstalledExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../composition.js";
import { reconcileListenerProcesses, startAutoStartProcesses, stopExtensionProcesses } from "./extension-processes.js";
import { listenerOwnership } from "./listener/listener-state.js";

// ONE EXTENSION SWITCHED ON OR OFF, whoever asks: its switch on the Extensions page, or Get apps for one that is an app
// (native-apps/sources/view-sources.ts).

// (2026-11-26) The automations an extension's listener fires say why they went quiet once it is switched off, as an off
// watch kind's do on each check: a listener has no check to fail, so it is said now, once, on each of them. The Visitor
// chat's chats are the case: anyone may switch that extension off, and its chats would otherwise just stop answering.
// Read before the switch moves, since only the extension that owns a provider's listener fires its automations; undefined
// for one that owns none.
const sourceOffSayer = async (services: Services, extension: InstalledExtension): Promise<(() => Promise<void>) | undefined> => {
    const listener = extension.manifest.contributes?.listener;
    if (listener === undefined || (await listenerOwnership(services)).owners.get(listener.provider) !== extension.id) {
        return undefined;
    }
    return () => saySourceOff(services, extension, listener);
};

const saySourceOff = async (
    services: Pick<Services, "automations" | "logger">,
    extension: InstalledExtension,
    listener: NonNullable<NonNullable<InstalledExtension["manifest"]["contributes"]>["listener"]>,
): Promise<void> => {
    const detail = `${listener.automation.label} is switched off: its extension (${extension.id}) is off in Extensions, so nothing reaches this automation until it is switched back on.`;
    for (const automation of await services.automations.list()) {
        if (automation.enabled && automation.trigger.kind === "listener" && automation.trigger.provider === listener.provider) {
            await services.automations
                .recordRun(automation.id, { at: Date.now(), outcome: "error", detail })
                .catch((error: Error) => services.logger.warn({ err: error, automation: automation.id }, "an off source's automation could not be told"));
        }
    }
};

export const switchExtension = async (services: Services, extension: InstalledExtension, on: boolean): Promise<void> => {
    const sayOff = on ? undefined : await sourceOffSayer(services, extension);
    await writeExtensionEnablement(services.workspace.root, extensionIdOf(extension.manifest), on);
    await sayOff?.();
    // Only declared processes land now; everything else the switch reaches rebuilds on its own cadence.
    // The tab states which of those an extension has, rather than leave the delay to be discovered.
    if (on) {
        await startAutoStartProcesses(services, extension);
    } else {
        stopExtensionProcesses(services, extension.id, extension.manifest);
    }
    // A listener gateway is wanted only while its provider is: an enabled automation, a connected capability.
    void reconcileListenerProcesses(services);
    // Backend converges the same way: the host restarts on the new set, so /x stops answering now, not later.
    services.extensionBackend.restart();
};
