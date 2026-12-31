import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { startPeriodic } from "@intentic/base/async";
import { extensionApiVersion, satisfiesEngines } from "@intentic/extension-api/protocol";
import { backendToolPathsOf, declaredOfBackend } from "@intentic/extension-manifest";
import type { Logger } from "pino";
import { tokenEquals } from "../../auth/auth.js";
import type { ExtensionGrant } from "../../auth/grants.js";
import { extensionRuntimeAbsent, RUNTIME_ABSENT_DETAIL } from "../../capabilities/extension-inventory/extension-readiness.js";
import { enabledExtensions, type ExtensionHost, type InstalledExtension } from "../../capabilities/extension-inventory/installed-extensions.js";
import { pluginMcpWarning } from "../../capabilities/extension-inventory/plugin-mcp-warning.js";
import { whilePresent } from "../../system/presence.js";
import { listenerOwnershipOf } from "../listener/listener-state.js";
import { prepareExtensionDirs } from "../runtime/extension-state.js";
import { activationKeyOf, type BackendHostExtension } from "./backend-host-config.js";
import type { BackendStatus } from "./backend-supervisor.js";

// Which backends there are to run and what each extension's token may do, whichever host runs them: today's one realm
// (backend-supervisor.ts) or the rebuilt one (threads/threads-supervisor.ts). One roster per daemon, so a token minted
// before the daemon fell back from one to the other still resolves.

// An /x path as the backend host routes it: segments decoded and empty ones dropped, so neither `%6Dcp` nor `//mcp`
// reads as a different path here than it does there.
const namespacePath = (pathname: string): { readonly extension: string; readonly rest: string } | undefined => {
    const segments = pathname
        .split("/")
        .filter((segment) => segment !== "")
        .map((segment) => {
            try {
                return decodeURIComponent(segment);
            } catch {
                return segment;
            }
        });
    return segments[0] !== "x" || segments[1] === undefined ? undefined : { extension: segments[1], rest: segments.slice(2).join("/") };
};

// A server bundle's content digest: the code the host would load. A bundle it cannot read hashes as absent, which a
// later converge that can read it tells apart.
export const bundleDigest = async (dir: string, server: string): Promise<string> =>
    readFile(join(dir, server)).then(
        (bytes) => createHash("sha256").update(bytes).digest("hex"),
        () => "unreadable",
    );

// Everything the host process is handed that it cannot re-read at request time: which backends, from where, their code,
// and what each is told at activation.
export const hostKeyOf = (workspaceRoot: string, runnable: readonly BackendHostExtension[]): string =>
    JSON.stringify({
        workspaceRoot,
        extensions: runnable.map(activationKeyOf).toSorted(),
    });

// How often every running backend is asked how it is while an editor is connected to read it; the first ask follows the
// host becoming healthy, and an editor connecting, at once.
const HEALTH_SWEEP_MS = 30_000;

// Runs `sweep` at once when an editor connects and every HEALTH_SWEEP_MS while one stays; answers the stop.
export const sweepWhileWatched = (sweep: () => Promise<void>): (() => void) =>
    whilePresent(() => {
        // allow(product-polling): an extension's own health() is its code's answer, which no backend pushes; asked only while an editor is connected to show it.
        const sweeping = startPeriodic({ warmupMs: 0, everyMs: HEALTH_SWEEP_MS, run: sweep });
        return () => sweeping.dispose();
    });

export interface CollectedBackends {
    readonly runnable: readonly BackendHostExtension[];
    // The rows only the daemon knows: an extension whose code is not here, or that needs another version.
    readonly reported: readonly BackendStatus[];
    // Every enabled extension's grant, by token.
    readonly tokenReach: ReadonlyMap<string, ExtensionGrant>;
    readonly tools: ReadonlyMap<string, readonly string[]>;
    readonly owners: ReadonlyMap<string, string>;
    // The runnable ones whose code did not come with the image.
    readonly outside: readonly string[];
}

export interface BackendRoster {
    readonly collect: () => Promise<CollectedBackends>;
    // Read at request time from then on: which tokens resolve and which /x paths are MCP endpoints.
    readonly adopt: (collected: CollectedBackends) => void;
    readonly isToolPath: (pathname: string) => boolean;
    readonly verifyExtensionToken: (presented: string) => ExtensionGrant | undefined;
    readonly grantFor: (extension: InstalledExtension) => string;
}

export const createBackendRoster = (services: () => ExtensionHost, logger: Logger): BackendRoster => {
    // Minted once per daemon lifetime so a restart doesn't invalidate an in-flight token; reach resolves separately.
    const tokens = new Map<string, string>();
    const tokenFor = (id: string): string => {
        const existing = tokens.get(id);
        if (existing !== undefined) {
            return existing;
        }
        const minted = randomBytes(32).toString("hex");
        tokens.set(id, minted);
        return minted;
    };
    // Token to the grant it was minted for, as of the last converge: every enabled extension, backend or not.
    let reach: ReadonlyMap<string, ExtensionGrant> = new Map();
    // Extension id to the MCP endpoint paths its cli contributions declare, as of the last converge.
    let toolPaths: ReadonlyMap<string, readonly string[]> = new Map();
    // Listener provider to its owning extension, as of the last converge (listener-state.ts). A declaration another
    // extension owns is left out of the grant; one the last converge has not seen yet (an install racing its converge) is
    // granted, and the listener routes resolve the owner again per request.
    let listenerOwners: ReadonlyMap<string, string> = new Map();
    const grantOf = (extension: InstalledExtension, owners: ReadonlyMap<string, string> = listenerOwners): ExtensionGrant => {
        const provider = extension.manifest.contributes?.listener?.provider;
        const owner = provider === undefined ? undefined : owners.get(provider);
        return {
            id: extension.id,
            permissions: extension.manifest.permissions?.daemon ?? [],
            ...(provider === undefined || (owner !== undefined && owner !== extension.id) ? {} : { listener: provider }),
        };
    };
    // A refused listener declaration is said once per extension per daemon, at load; the Extensions list says it too.
    const warnedListener = new Set<string>();

    const warnPluginMcp = pluginMcpWarning(logger);

    // A backend's reach is enforced on the daemon side, by its token; the host is handed the same list only to refuse a
    // typed call before sending it.
    const collect = async (): Promise<CollectedBackends> => {
        const runnable: BackendHostExtension[] = [];
        const outside: string[] = [];
        const reported: BackendStatus[] = [];
        const tokenReach = new Map<string, ExtensionGrant>();
        const tools = new Map<string, readonly string[]>();
        const enabled = await enabledExtensions(services());
        const ownership = await listenerOwnershipOf(services(), enabled);
        for (const [id, problem] of ownership.refused) {
            if (!warnedListener.has(id)) {
                warnedListener.add(id);
                logger.warn({ extension: id }, problem);
            }
        }
        for (const extension of enabled) {
            // Every enabled extension resolves, not just a backend's: its processes carry the same token.
            const grant = grantOf(extension, ownership.owners);
            await warnPluginMcp(extension);
            tokenReach.set(tokenFor(extension.id), grant);
            const server = extension.manifest.server;
            if (server === undefined) {
                continue;
            }
            tools.set(extension.id, backendToolPathsOf(extension.manifest));
            if (!satisfiesEngines(extension.manifest.engines.intentic, extensionApiVersion)) {
                reported.push({
                    id: extension.id,
                    state: "incompatible",
                    detail: `needs intentic ${extension.manifest.engines.intentic}; this daemon provides ${extensionApiVersion}`,
                });
                continue;
            }
            // A core image can bake the manifest without its tree; not loading is the only honest answer here too.
            if (await extensionRuntimeAbsent(extension)) {
                reported.push({ id: extension.id, state: "absent", detail: RUNTIME_ABSENT_DETAIL });
                continue;
            }
            // Its own directories exist before its code runs, made here rather than by the host, which reads no daemon state.
            const dirs = await prepareExtensionDirs(services().workspace.root, extension.manifest);
            if (extension.source !== "builtin") {
                outside.push(extension.id);
            }
            runnable.push({
                id: extension.id,
                dir: extension.dir,
                server,
                daemonToken: tokenFor(extension.id),
                daemonPermissions: grant.permissions,
                ...declaredOfBackend(extension.manifest),
                bundle: await bundleDigest(extension.dir, server),
                ...dirs,
            });
        }
        return { runnable, reported, tokenReach, tools, owners: ownership.owners, outside };
    };

    return {
        collect,
        adopt: (collected) => {
            reach = collected.tokenReach;
            toolPaths = collected.tools;
            listenerOwners = collected.owners;
        },
        isToolPath: (pathname) => {
            const at = namespacePath(pathname);
            return at !== undefined && (toolPaths.get(at.extension) ?? []).some((path) => at.rest === path || at.rest.startsWith(`${path}/`));
        },
        verifyExtensionToken: (presented) => {
            for (const [token, grant] of reach) {
                if (tokenEquals(presented, token)) {
                    return grant;
                }
            }
            return undefined;
        },
        grantFor: (extension) => {
            const token = tokenFor(extension.id);
            reach = new Map(reach).set(token, grantOf(extension));
            return token;
        },
    };
};
