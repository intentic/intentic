import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { declaredReachOf, type ExtensionManifest, type ProcessContribution } from "@intentic/extension-manifest";
import { EXTENSION_PROCESS_ENV } from "@intentic/sandbox-contract/extension-protocol";
import type { Services } from "../composition.js";
import { extensionRuntimeAbsent } from "../capabilities/extension-inventory/extension-readiness.js";
import { enabledExtensions, type ExtensionHost, extensionInventory, type InstalledExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import { listenerOwnership, listenerProcessesDesired, listenerState } from "./listener/listener-state.js";
import { prepareExtensionDirs } from "./runtime/extension-state.js";
import { cachedInstalledExtensions } from "../capabilities/contributions.js";
import { extensionProcessKey } from "../capabilities/extension-dirs.js";

// Where a declared process runs: its extension's directory, which for an install in dev mode is the source checkout.
const processCwd = (extension: InstalledExtension, process: ProcessContribution): string =>
    process.cwd === undefined ? extension.dir : join(extension.dir, process.cwd);

export const startExtensionProcess = async (services: Services, extension: InstalledExtension, process: ProcessContribution): Promise<void> => {
    const key = extensionProcessKey(extension.id, process.name);
    const dirs = await prepareExtensionDirs(services.workspace.root, extension.manifest);
    const token = services.extensionBackend.grantFor(extension);
    await services.serviceProcesses.start(key, {
        command: process.command,
        cwd: processCwd(extension, process),
        // Where the extension host runs threads, a process that is also a module runs on one. Not from another folder than
        // its extension's: the module is named from there.
        hosted: process.module === undefined || process.cwd !== undefined ? undefined : { extension: extension.id, outside: extension.source !== "builtin", module: process.module },
        // Everything `connectExtensionProcess` (@intentic/extension-api/runtime) builds the process's api from, the same
        // api its extension's backend is handed. It reaches the daemon over loopback with its extension's own token, so
        // it gets the reach the manifest declared (`permissions.daemon`, plus its listener provider's routes and its own
        // routes), never the panel token's; the workspace root lets it write into the workspace.
        env: {
            [EXTENSION_PROCESS_ENV.daemon]: `http://127.0.0.1:${services.config.sandbox.port}`,
            [EXTENSION_PROCESS_ENV.token]: token,
            // Gateways published before the per-extension-token rename still read this name. It carries the same narrow
            // grant, never the real panel token; listener routes accept its old header under the same ownership checks.
            INTENTIC_PANEL_TOKEN: token,
            [EXTENSION_PROCESS_ENV.id]: extension.id,
            [EXTENSION_PROCESS_ENV.workspace]: services.workspace.root,
            [EXTENSION_PROCESS_ENV.dir]: extension.dir,
            [EXTENSION_PROCESS_ENV.state]: dirs.stateDir,
            [EXTENSION_PROCESS_ENV.cache]: dirs.cacheDir,
            [EXTENSION_PROCESS_ENV.permissions]: JSON.stringify(extension.manifest.permissions?.daemon ?? []),
            // What it may hear, hold and run besides (2026-11-26): its runtime asks for these and refuses the rest.
            [EXTENSION_PROCESS_ENV.declared]: JSON.stringify(declaredReachOf(extension.manifest.permissions)),
        },
    });
};

const processesOf = (manifest: ExtensionManifest | undefined): readonly ProcessContribution[] => manifest?.contributes?.processes ?? [];

// Every declared process of one install, running or not: stopping a key nothing holds is a no-op.
export const stopExtensionProcesses = (services: Pick<Services, "serviceProcesses">, id: string, manifest: ExtensionManifest | undefined): void => {
    for (const process of processesOf(manifest)) {
        services.serviceProcesses.stop(extensionProcessKey(id, process.name));
    }
};

// The keys these extensions declare. The dashed ids make a bare prefix match ambiguous, so one of these is spared where
// what an extension no longer declares is stopped by its prefix.
const claimedBy = (extensions: readonly InstalledExtension[]): ReadonlySet<string> =>
    new Set(extensions.flatMap(({ id, manifest }) => processesOf(manifest).map((process) => extensionProcessKey(id, process.name))));

const stopUnclaimed = (services: Services, ids: readonly string[], claimed: ReadonlySet<string>): void => {
    const prefixes = ids.map((id) => extensionProcessKey(id, ""));
    for (const { key } of services.serviceProcesses.list()) {
        if (!claimed.has(key) && prefixes.some((prefix) => key.startsWith(prefix))) {
            services.serviceProcesses.stop(key);
        }
    }
};

// Combines both halves of the spawn gate: runtime presence, and, for a listener extension, its provider being wanted.
// Also used in reverse by the health watch: a process not running is only suspicious if this gate would start it.
export const processesDesired = async (services: Services, extension: InstalledExtension): Promise<boolean> => {
    if (await extensionRuntimeAbsent(extension)) {
        return false;
    }
    const listener = extension.manifest.contributes?.listener;
    if (listener === undefined) {
        return true;
    }
    // A listener another extension owns is refused (listener-state.ts): its gateway would only be turned away. An owner
    // not known yet (the cache not rebuilt since an install) is left to the routes, which resolve it per request.
    const owner = (await listenerOwnership(services)).owners.get(listener.provider);
    if (owner !== undefined && owner !== extension.id) {
        return false;
    }
    return listenerProcessesDesired(await listenerState(services, listener.provider));
};

// Starts one extension's autoStart processes, called after install and at boot convergence.
// A listener extension's processes run only while its provider is wanted; nothing starts for a disabled integration.
export const startAutoStartProcesses = async (services: Services, extension: InstalledExtension): Promise<void> => {
    if (!(await processesDesired(services, extension))) {
        return;
    }
    for (const process of processesOf(extension.manifest).filter(({ autoStart }) => autoStart === true)) {
        await startExtensionProcess(services, extension, process);
    }
};

// Boot convergence: brings autoStart processes back up for every installed extension after a restart. Best-effort.
export const startAllExtensionProcesses = async (services: Services): Promise<void> => {
    for (const extension of await enabledExtensions(services)) {
        await startAutoStartProcesses(services, extension);
    }
};

// Poke timeout: the gateway is loopback-local, so anything slower means a wedged process (poll is the fallback).
const GATEWAY_POKE_TIMEOUT_MS = 10_000;

// Tells a running gateway to re-read listener state now instead of waiting its own ~30s poll cycle.
// Best-effort: a fresh gateway reconciles at boot anyway, and a failed poke just leaves the poll to converge.
const pokeListenerGateway = async (services: Services, key: string): Promise<void> => {
    const port = await services.serviceProcesses.listeningPortOf(key);
    if (port === undefined) {
        return;
    }
    await fetch(`http://127.0.0.1:${port}/reconcile`, { method: "POST", signal: AbortSignal.timeout(GATEWAY_POKE_TIMEOUT_MS) }).catch(
        (error: unknown) => services.logger.debug({ err: error, key }, "listener gateway poke failed, its own poll will converge"),
    );
};

// Converges listener-extension processes after an automations/capabilities mutation: starts, stops, pokes as needed.
// Best-effort and detached; a reconcile failure logs but never fails the mutation that triggered it.
export const reconcileListenerProcesses = async (services: Services): Promise<void> => {
    try {
        for (const extension of await enabledExtensions(services)) {
            if (extension.manifest.contributes?.listener === undefined) {
                continue;
            }
            const desired = await processesDesired(services, extension);
            for (const process of processesOf(extension.manifest).filter(({ autoStart }) => autoStart === true)) {
                const key = extensionProcessKey(extension.id, process.name);
                if (desired) {
                    await startExtensionProcess(services, extension, process);
                    await pokeListenerGateway(services, key);
                } else {
                    services.serviceProcesses.stop(key);
                }
            }
        }
    } catch (error) {
        services.logger.warn({ err: error }, "listener process reconcile failed");
    }
};

// (2026-12-24) Starts every listener extension's running processes over: after the machine resumed from suspend, their
// connections are dead without a word, and what each did on being told of the sleep is undone at its start. The others hold
// no connection of the kind and keep running, so a heavy one (a document server) costs the wake nothing.
export const restartListenerProcesses = async (services: Services): Promise<void> => {
    try {
        for (const extension of await enabledExtensions(services)) {
            if (extension.manifest.contributes?.listener !== undefined) {
                await moveProcesses(services, extension, true);
            }
        }
    } catch (error) {
        services.logger.warn({ err: error }, "restarting the listener extensions' processes failed");
    }
};

// Which workspace extensions wait for approval moves both ways at once now: a land's files reach the watcher, which
// stops what the pending ones run, as the land's own approval starts them (landed-extensions.ts). Run one after the
// other, the stop never reads the list from before the yes and then stops what the yes just started.
// one queue for the daemon's one process supervisor, holding nothing once it drains
const pendingTurns = keyedLock<"pending">();
export const whilePendingSettles = <T>(task: () => Promise<T>): Promise<T> => pendingTurns("pending", task);

// Stops whatever a workspace extension left running once it waits for approval again, including a process it has
// since renamed.
export const stopPendingExtensionProcesses = (services: Services): Promise<void> => whilePendingSettles(() => stopPending(services));

const stopPending = async (services: Services): Promise<void> => {
    try {
        const inventory = await extensionInventory(services);
        if (inventory.pending.length > 0) {
            stopUnclaimed(services, inventory.pending.map(({ id }) => id), claimedBy(inventory.extensions));
        }
    } catch (error) {
        services.logger.warn({ err: error }, "stopping pending extensions' processes failed");
    }
};

// Moves what installs have running onto the directory each runs from now: dev mode pointed one at its source checkout,
// or back at the pinned copy. Idempotent, so the route that made the switch and the watcher that saw the pointer file
// change can both call it: a process already where it belongs is left alone. One the extension no longer declares (a
// checkout that renamed it) is stopped. `restart` names installs
// whose running processes restart even in place (a rebuild), and `autoStart` those whose autoStart processes come up
// too; the watcher passes neither, so a process the owner stopped stays stopped.
export const followExtensionDirs = async (
    services: Services,
    options: { readonly restart?: ReadonlySet<string>; readonly autoStart?: ReadonlySet<string> } = {},
): Promise<void> => {
    try {
        const inventory = await extensionInventory(services);
        const claimed = claimedBy([...inventory.extensions, ...inventory.pending]);
        for (const extension of inventory.extensions.filter((candidate) => candidate.source === "installed")) {
            stopUnclaimed(services, [extension.id], claimed);
            await moveProcesses(services, extension, options.restart?.has(extension.id) === true);
            if (extension.enabled && options.autoStart?.has(extension.id) === true) {
                await startAutoStartProcesses(services, extension);
            }
        }
    } catch (error) {
        services.logger.warn({ err: error }, "moving extension processes onto their directories failed");
    }
};

// Restarts each running declared process that was started somewhere else than its directory now, or every running one
// when `restart`; one the switch would not start again stays stopped.
const moveProcesses = async (services: Services, extension: InstalledExtension, restart: boolean): Promise<void> => {
    for (const process of processesOf(extension.manifest)) {
        const key = extensionProcessKey(extension.id, process.name);
        const status = services.serviceProcesses.statusOf(key);
        const inPlace = status?.cwd === processCwd(extension, process);
        if (status === undefined || (inPlace && !restart)) {
            continue;
        }
        services.serviceProcesses.stop(key);
        const wanted = extension.enabled && (await processesDesired(services, extension));
        if (wanted) {
            await startExtensionProcess(services, extension, process);
        }
    }
};

// Keyed by the cached extension list from cachedInstalledExtensions, so it rebuilds only when extensions change.
const processIndexCache = new WeakMap<readonly InstalledExtension[], Map<string, { extensionId: string; processName: string }>>();

// Maps a process's panel key to its extension id and process name; dashes make tmux names ambiguous to parse.
export const extensionProcessIndex = async (services: ExtensionHost): Promise<Map<string, { extensionId: string; processName: string }>> => {
    const installed = await cachedInstalledExtensions(services);
    const cached = processIndexCache.get(installed);
    if (cached !== undefined) {
        return cached;
    }
    const index = new Map<string, { extensionId: string; processName: string }>();
    for (const extension of installed) {
        for (const process of processesOf(extension.manifest)) {
            index.set(extensionProcessKey(extension.id, process.name), { extensionId: extension.id, processName: process.name });
        }
    }
    processIndexCache.set(installed, index);
    return index;
};
