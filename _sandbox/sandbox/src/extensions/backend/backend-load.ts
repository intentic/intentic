import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { errorMessage } from "@intentic/base/errors";
import type { ExtensionServerModule, ServerActivation } from "@intentic/extension-api";
import { activateServerModule, createServerApi, deactivateWithin, type ServerApiSlots } from "@intentic/extension-api/runtime";
import type { BackendDeviceConfig, BackendExtensionStatus, BackendHostExtension } from "./backend-host-config.js";

// One extension's code brought in and let go of, wherever a backend runs: the one realm of today's host
// (backend-host.ts) or a thread of the rebuilt one (threads/). Runs beside the daemon, never in it: imports nothing of
// its services, store or logger.

const moduleCache = createRequire(import.meta.url).cache;

export interface LoadedExtension {
    readonly extension: BackendHostExtension;
    readonly status: BackendExtensionStatus;
    readonly slots?: ServerApiSlots;
    readonly activation?: ServerActivation;
}

// What loading one needs of the host it runs in.
export type LoadingHost = Pick<BackendDeviceConfig, "daemonUrl" | "workspaceRoot">;

// `onSlots` is handed what the runtime holds open for it before its code runs, for a caller that may give up on an
// activation still under way.
export const loadOne = async (config: LoadingHost, extension: BackendHostExtension, onSlots?: (slots: ServerApiSlots) => void): Promise<LoadedExtension> => {
    const slots = createServerApi({
        id: extension.id,
        daemonUrl: config.daemonUrl,
        token: extension.daemonToken,
        permissions: extension.daemonPermissions,
        workspaceRoot: config.workspaceRoot,
        extensionDir: extension.dir,
        stateDir: extension.stateDir,
        cacheDir: extension.cacheDir,
        declared: extension.declared,
        watchKinds: extension.watchKinds,
        appSource: extension.appSource === true,
    });
    onSlots?.(slots);
    try {
        // A reload must import the new code, and the two runtimes cache a module differently: Node by its whole URL, so
        // the digest in the query is a new module; Bun by its path alone, so its entry is dropped first (Node keeps ESM
        // out of require.cache, where the delete is a no-op).
        const file = join(extension.dir, extension.server);
        delete moduleCache[file];
        const url = `${pathToFileURL(file).href}?v=${encodeURIComponent(extension.bundle)}`;
        const imported = (await import(url)) as Partial<ExtensionServerModule> & { default?: ExtensionServerModule };
        const activation = await activateServerModule(imported, slots.api, { extensionId: extension.id });
        return { extension, slots, activation, status: { id: extension.id, state: "running", ...(activation.deactivate === undefined ? {} : { reloadable: true }) } };
    } catch (error) {
        slots.close();
        // Whatever a failed activation started before it threw has nothing to stop it, so only a restart replaces it.
        return { extension, status: { id: extension.id, state: "error", detail: errorMessage(error) } };
    }
};

// Lets one activation go: its own deactivate under the deadline, then what the runtime held open for it.
export const unload = async (loaded: LoadedExtension): Promise<void> => {
    if (loaded.activation !== undefined) {
        await deactivateWithin(loaded.activation, (message) => console.log(`[${loaded.extension.id}] ${message}`));
    }
    loaded.slots?.close();
};
