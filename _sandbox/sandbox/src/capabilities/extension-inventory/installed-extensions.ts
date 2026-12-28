import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isMissing } from "@intentic/base/errors";
import { type ExtensionManifest, extensionIdOf } from "@intentic/extension-manifest";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ExtensionSummary, InvalidWorkspaceExtension } from "@intentic/sandbox-contract/schemas/extension-updates";
import { cachedEnabledExtensions } from "../contributions.js";
import {
    extensionDir,
    extensionRootOf,
    parseExtensionManifest,
    readExtensionManifest,
    workspaceExtensionsRoot,
} from "../extension-dirs.js";
import { opt } from "../../opt.js";
import { type ExtensionApproval, extensionApprovals } from "./extension-approvals.js";
import { checkDevCheckout, type InstalledDev, readExtensionDev } from "./extension-dev.js";
import { readExtensionEnablement } from "./extension-enablement.js";

// Structural subset of Services the enumerator needs; callers pass `services` or a small adapter with the same fields.
export interface ExtensionHost {
    readonly workspace: { readonly root: string };
    readonly files: { readonly read: (absPath: string) => Promise<string | undefined> };
    readonly capabilities: { readonly list: () => Promise<Capability[]> };
    // historyRoot holds the owner's approvals of workspace extensions (extension-approvals.ts).
    readonly config: { readonly extensionsDir: string; readonly historyRoot: string };
}

// Enumerates image-baked, git-installed, and workspace extensions as one list every consumer iterates.
// Baked ones ship in the image (UI ones manifest-only); workspace ones report a parse failure instead of skipping it.

export interface InstalledExtension {
    // Routing handle: the capability entry id for a git-installed extension, else the manifest's publisher.name.
    readonly id: string;
    // The manifest's directory (config.path applied for git-installed).
    readonly dir: string;
    readonly manifest: ExtensionManifest;
    // Where the code comes from (ExtensionSummary); a live-edited workspace dir is hashed, not sha-pinned.
    readonly source: ExtensionSummary["source"];
    // Owner's switch; a disabled extension stays listed (its row still renders) but drops from enabledExtensions().
    readonly enabled: boolean;
    // A git install pointed at a source checkout (extension-dev.ts): `dir` and `manifest` are the checkout's unless
    // `held` says why the pinned copy still runs. `source` stays "installed" either way, so nothing that deletes or
    // updates an install ever reaches the checkout.
    readonly dev?: InstalledDev;
}

// A workspace extension the owner has not approved with the powers it declares now: enumerated for its row and the
// routes that only read or delete it, never among the extensions anything runs.
export interface PendingExtension extends InstalledExtension {
    readonly approval: ExtensionApproval;
}

// What one enumeration finds: what runs, the folders that failed to parse, and what waits for the owner's approval.
export interface ExtensionInventory {
    readonly extensions: InstalledExtension[];
    readonly invalid: InvalidWorkspaceExtension[];
    readonly pending: PendingExtension[];
}

// Whether one is on; `unasked` is what it is until somebody said, on unless given.
type EnabledOf = (manifest: ExtensionManifest, unasked?: boolean) => boolean;

/** The views by which an extension is one of the sandbox's apps (native-apps/sources/view-sources.ts). */
export const appViewsOf = (manifest: ExtensionManifest) => (manifest.contributes?.views ?? []).filter((view) => view.surface === "app");

// (2026-12-28) An app the image carries is one to get, like the programs beside it: a sandbox comes with it and has it
// once somebody asked for it. One that shows anything else as well is part of the sandbox, and on.
const isApp = (manifest: ExtensionManifest): boolean => {
    const views = manifest.contributes?.views ?? [];
    return views.length > 0 && appViewsOf(manifest).length === views.length;
};

/** What an extension is until somebody switched it. */
export const comesOn = ({ source, manifest }: Pick<InstalledExtension, "source" | "manifest">): boolean => source !== "builtin" || !isApp(manifest);

const bakedExtensions = async (services: ExtensionHost, enabledOf: EnabledOf): Promise<InstalledExtension[]> => {
    const root = services.config.extensionsDir;
    if (root === "") {
        return [];
    }
    let names: string[];
    try {
        // Directory order varies by filesystem; keep the inventory and contribution precedence stable.
        names = (await readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .toSorted();
    } catch (error) {
        // Only an absent root is "none": an unlistable one read as empty would stop every extension it holds.
        if (isMissing(error)) {
            return [];
        }
        throw error;
    }
    const read = await Promise.all(names.map(async (name) => ({ dir: join(root, name), manifest: await readExtensionManifest(join(root, name)) })));
    return read.flatMap(({ dir, manifest }) =>
        manifest === undefined ? [] : [{ id: extensionIdOf(manifest), dir, manifest, source: "builtin" as const, enabled: enabledOf(manifest, !isApp(manifest)) }],
    );
};

// Workspace-extension directories, plus ones that failed to be one; `taken` holds every id other sources answer for.
// A collision is reported like a parse failure, and the owner's approval (a land that carried it, or the Approve press)
// stands in for the install moment a folder never has: one not approved with the powers it declares now is pending, and
// still holds its id.
const workspaceExtensions = async (
    services: ExtensionHost,
    enabledOf: EnabledOf,
    taken: ReadonlySet<string>,
): Promise<ExtensionInventory> => {
    const root = workspaceExtensionsRoot(services.workspace.root);
    let names: string[];
    try {
        names = (await readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
            .map((entry) => entry.name)
            .toSorted();
    } catch (error) {
        if (isMissing(error)) {
            return { extensions: [], invalid: [], pending: [] };
        }
        throw error;
    }
    const extensions: InstalledExtension[] = [];
    const invalid: InvalidWorkspaceExtension[] = [];
    const pending: PendingExtension[] = [];
    // Read only once a folder parses, so a workspace with none never touches the ledger.
    let approvalOf: Awaited<ReturnType<typeof extensionApprovals>> | undefined;
    const seen = new Set(taken);
    // Read together, then judged in name order: the first folder to claim an id keeps it.
    const read = await Promise.all(names.map(async (name) => ({ name, dir: join(root, name), result: await parseExtensionManifest(join(root, name)) })));
    for (const { name, dir, result } of read) {
        if ("error" in result) {
            invalid.push({ dir: name, error: result.error });
            continue;
        }
        const id = extensionIdOf(result.manifest);
        if (seen.has(id)) {
            invalid.push({ dir: name, error: `the id "${id}" is already taken by another extension` });
            continue;
        }
        seen.add(id);
        approvalOf ??= await extensionApprovals(services.config.historyRoot);
        const extension: InstalledExtension = { id, dir, manifest: result.manifest, source: "workspace", enabled: enabledOf(result.manifest) };
        const approval = approvalOf(id, result.manifest);
        if (approval.approved) {
            extensions.push(extension);
        } else {
            pending.push({ ...extension, approval });
        }
    }
    return { extensions, invalid, pending };
};

// Baked first (a safety net; install already rejects the collision), then git-installed, then workspace.
// Switch is fixed on for automations: it is the sole control surface for an engine the daemon runs regardless (the
// scheduler, listeners and approval queue fire on their own). A core list, not a manifest field, so an extension cannot
// grant itself this. Approvals is fail-safe, not listed; workflows is not because a run is stopped from the agents board, which is core,
// and the page that designs them is a listed extension a sandbox may not have.
export const ESSENTIAL_EXTENSIONS: ReadonlySet<string> = new Set(["intentic.automations"]);

export const extensionInventory = async (services: ExtensionHost): Promise<ExtensionInventory> => {
    const [capabilities, enablement] = await Promise.all([services.capabilities.list(), readExtensionEnablement(services.workspace.root)]);
    // Keyed by publisher.name so the switch survives remove/re-add; essential reads enabled despite a stale false.
    const enabledOf: EnabledOf = (manifest, unasked = true) =>
        ESSENTIAL_EXTENSIONS.has(extensionIdOf(manifest)) || (enablement[extensionIdOf(manifest)] ?? unasked);
    const installs = capabilities.filter((capability) => capability.kind === "extension");
    // Read once, and only when there is an install to apply it to.
    const pointers = installs.length === 0 ? {} : await readExtensionDev(services.workspace.root);
    const installedOf = async (capability: (typeof installs)[number]): Promise<InstalledExtension[]> => {
        const dir = extensionRootOf(extensionDir(services.workspace.root, capability.id), capability.config.path);
        const manifest = await readExtensionManifest(dir);
        if (manifest === undefined) {
            return [];
        }
        const pinned: InstalledExtension = { id: capability.id, dir, manifest, source: "installed", enabled: enabledOf(manifest) };
        const pointer = pointers[capability.id];
        if (pointer === undefined) {
            return [pinned];
        }
        // A pointer that fails its check leaves the pinned copy running, and says why on the row.
        const roots = { root: services.workspace.root, historyRoot: services.config.historyRoot };
        const checked = await checkDevCheckout(roots, pointer.path, manifest, capability.config.path);
        return [
            "held" in checked
                ? { ...pinned, dev: { checkout: checked.checkout ?? pointer.path, held: checked.held, ...opt("place", checked.place) } }
                : { ...pinned, dir: checked.dir, manifest: checked.manifest, dev: { checkout: checked.checkout, place: checked.place } },
        ];
    };
    const [baked, ...installedEach] = await Promise.all([bakedExtensions(services, enabledOf), ...installs.map(installedOf)]);
    const installed = installedEach.flat();
    const bakedIds = new Set(baked.map((extension) => extension.id));
    const pinned = [...baked, ...installed.filter((extension) => !bakedIds.has(extension.id))];
    const taken = new Set(pinned.flatMap((extension) => [extension.id, extensionIdOf(extension.manifest)]));
    const workspace = await workspaceExtensions(services, enabledOf, taken);
    return { extensions: [...pinned, ...workspace.extensions], invalid: workspace.invalid, pending: workspace.pending };
};

export const installedExtensions = async (services: ExtensionHost): Promise<InstalledExtension[]> => (await extensionInventory(services)).extensions;

// What the daemon actually wires up; only the list route wants the full set (a disabled row still needs its toggle).
// Every other consumer iterates this one: disabled means no plugin dir, PATH entry, listener, card, or env var.
export const enabledExtensions = async (services: ExtensionHost): Promise<InstalledExtension[]> =>
    (await installedExtensions(services)).filter((extension) => extension.enabled);

// Whether a turn gets what an extension brings of its own (its card-less tool servers, its agent plugin): the role's
// `extensions` shelf, absent meaning every one. One predicate for the MCP mounts and the plugin dirs alike.
export const extensionGranted = (shelf: readonly string[] | undefined, extensionId: string): boolean => shelf === undefined || shelf.includes(extensionId);

// An enabled extension's agent plugin: the extension's id, its manifest name, the plugin's dir, and where the extension
// comes from (a baked one's code is the image's, which the settings-hook gate does not ask about).
export interface ExtensionAgentDir {
    readonly id: string;
    readonly name: string;
    readonly dir: string;
    readonly source: InstalledExtension["source"];
}

// Each enabled extension contributing an agent plugin; `contributes.agent.path` is relative to the extension root. Read
// off the cached inventory (contributions.ts), since every turn's mounts ask.
export const extensionAgentDirsOf = async (services: ExtensionHost): Promise<ExtensionAgentDir[]> => {
    const dirs: ExtensionAgentDir[] = [];
    for (const extension of await cachedEnabledExtensions(services)) {
        const agent = extension.manifest.contributes?.agent;
        if (agent === undefined) {
            continue;
        }
        const dir = agent.path === undefined ? extension.dir : join(extension.dir, agent.path);
        dirs.push({ id: extension.id, name: extension.manifest.name, dir, source: extension.source });
    }
    return dirs;
};

// Absolute `bin` dirs of enabled extensions shipping CLIs, prepended to the turn's PATH so a tool resolves by name, and
// kept for a person's new terminals (terminal-path-sync.ts); off the cached inventory, since every turn's
// environment asks.
export const extensionBinDirsOf = async (services: ExtensionHost): Promise<string[]> => {
    const dirs: string[] = [];
    for (const extension of await cachedEnabledExtensions(services)) {
        const bin = extension.manifest.contributes?.bin;
        if (bin !== undefined) {
            dirs.push(join(extension.dir, bin));
        }
    }
    return dirs;
};

// Every realtime-listener provider an enabled extension declares, mapped to its event types; used by the activity feed.
// Not automations' trigger catalogue (automations/catalog.ts), which also covers the daemon's own sources.
export const listenerProvidersOf = async (services: ExtensionHost): Promise<Map<string, Set<string>>> => {
    const providers = new Map<string, Set<string>>();
    for (const extension of await enabledExtensions(services)) {
        const listener = extension.manifest.contributes?.listener;
        if (listener !== undefined) {
            providers.set(listener.provider, new Set(listener.events.map((event) => event.type)));
        }
    }
    return providers;
};
