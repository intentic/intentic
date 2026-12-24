import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { extensionApiVersion, satisfiesEngines } from "@intentic/extension-api/protocol";
import { extensionIdOf, type ProcessContribution } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { extensionsContract } from "@intentic/sandbox-contract/contracts/extensions.contract";
import { previewUrl } from "@intentic/sandbox-contract/ids/hostnames";
import { implement, ORPCError } from "@orpc/server";
import { requireMaintainer } from "../auth/owner-gates.js";
import { extensionDir, workspaceExtensionsRoot, extensionProcessKey } from "../capabilities/extension-dirs.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { approveExtension } from "../capabilities/extension-inventory/extension-approvals.js";
import { bundleRevisionOf, devSummaryOf } from "../capabilities/extension-inventory/extension-dev.js";
import { approveAndConverge } from "./extension-approve.js";
import { createExtensionDevRoutes } from "./extension-dev.routes.js";
import { writeExtensionEnablement } from "../capabilities/extension-inventory/extension-enablement.js";
import { reconcileListenerProcesses, startAutoStartProcesses, startExtensionProcess } from "./extension-processes.js";
import { planExtensionRemoval, removeExtension } from "./extension-removal.js";
import { type ExtensionSettings, readAllExtensionSettings, writeExtensionSettings } from "./extension-settings.js";
import { extensionReadiness, extensionRuntimeAbsent, RUNTIME_ABSENT_DETAIL } from "../capabilities/extension-inventory/extension-readiness.js";
import {
    applyExtensionUpdate,
    checkExtensionUpdates,
    previewExtensionUpdate,
    previousVersionOf,
    readExtensionUpdateState,
    refreshUpdatesIfStale,
    RegistryUnreachableError,
    revertExtensionUpdate,
    takeWaitingUpdates,
} from "./extension-updates.js";
import {
    ownsUpdateAnswer,
    type PolicyFile,
    policyOf,
    readUpdatePolicies,
    resolveUpdateDefaults,
    writeUpdateDefaults,
    writeUpdatePolicy,
} from "./extension-update-policy.js";
import { readExtensionUsage, recordExtensionUsage } from "./extension-usage.js";
import { tallyExtensionCalls } from "../product-usage/usage-tally.js";
import { ESSENTIAL_EXTENSIONS, extensionInventory, type InstalledExtension, installedExtensions, type PendingExtension } from "../capabilities/extension-inventory/installed-extensions.js";
import { listenerOwnership } from "./listener/listener-state.js";
import { writeWorkspaceExtension } from "./workspace-extension-scaffold.js";
import { publicAddressOf } from "../env.config.js";
import { opt } from "../opt.js";

// A workspace folder's `revision`: its declaration and its built bundle, fingerprinted together, so a land or an edit that
// moves either reads as new code to the editor's extension host. Other sources say theirs by commit or `dev`.
const workspaceRevisionOf = async (extension: InstalledExtension): Promise<string | undefined> => {
    if (extension.source !== "workspace") {
        return undefined;
    }
    const bundle = (await bundleRevisionOf(extension.dir, extension.manifest.entry)) ?? "";
    return createHash("sha256").update(JSON.stringify(extension.manifest)).update(bundle).digest("hex").slice(0, 12);
};

// Installed extensions (git-installed ∪ image-baked) resolved to manifests and settings; boots the web extension host.
// A checkout whose manifest no longer parses is skipped here; its capability row still shows status until re-added.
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

// A git install's update lifecycle, the one source that has it: its record, the checkout kept one back, and the answer
// about updates that applies to it (its own, or the sandbox's it follows).
const updateLifecycleOf = async (
    services: Services,
    id: string,
    identity: string,
    updates: Awaited<ReturnType<typeof readExtensionUpdateState>>,
    policies: PolicyFile,
): Promise<Pick<ExtensionSummary, "update" | "advisory" | "health" | "previous" | "updatePolicy" | "updatePolicyOwn">> => {
    const record = updates.extensions[identity];
    return {
        ...opt("update", record?.update),
        ...opt("advisory", record?.advisory),
        ...opt("health", record?.health),
        ...opt("previous", await previousVersionOf(services, id, undefined)),
        updatePolicy: policyOf(policies, identity),
        updatePolicyOwn: ownsUpdateAnswer(policies, identity),
    };
};

// A browser's batch of extension calls, per extension. Manifest filters the batch: an undeclared route is a stale
// browser's old manifest, dropped not refused. A removed extension's report is the same stale case, ignored, or the
// browser would retry it forever. The same calls are counted for the day (product-usage/), whose summary names only a
// first-party extension's; a count that fails to write is only a count.
const recordUsageReports = async (services: Services, reports: Readonly<Record<string, Readonly<Record<string, number>>>>): Promise<void> => {
    const installed = new Map((await installedExtensions(services)).map((extension) => [extension.id, extension]));
    const now = Date.now();
    const at = new Date(now).toISOString();
    await Promise.all(
        Object.entries(reports).flatMap(([id, used]) => {
            const extension = installed.get(id);
            if (extension === undefined) {
                return [];
            }
            const identity = extensionIdOf(extension.manifest);
            const declared = extension.manifest.permissions?.sandbox ?? [];
            const counted = Object.fromEntries(declared.flatMap((route) => (used[route] === undefined ? [] : [[route, used[route]]])));
            return [
                recordExtensionUsage(services.workspace.root, identity, declared, used, at),
                tallyExtensionCalls(services.config.historyRoot, identity, counted, now).catch((error: Error) =>
                    services.logger.warn({ err: error }, "product usage: an extension's calls were not counted"),
                ),
            ];
        }),
    );
};

// An extension's settings after a write. Merges: a secret key absent from the payload keeps its stored value (masked UI
// omits resending secrets), and a write naming what it changes touches nothing else, so a window opened an hour ago
// reverts nobody's newer choice.
const settingsAfter = (
    stored: ExtensionSettings,
    write: { readonly settings: ExtensionSettings; readonly changed?: readonly string[] | undefined },
    declaredKeys: ReadonlySet<string>,
    secretKeys: ReadonlySet<string>,
): ExtensionSettings => {
    const next = { ...stored };
    for (const key of write.changed?.filter((name) => declaredKeys.has(name)) ?? declaredKeys) {
        if (key in write.settings) {
            next[key] = write.settings[key]!;
        } else if (!secretKeys.has(key)) {
            delete next[key];
        }
    }
    return next;
};

export const createExtensionsRoutes = (services: Services) => {
    const i = implement(extensionsContract).$context<OrpcContext>();
    const root = services.workspace.root;
    const { zone, sandboxId } = publicAddressOf(services.config);
    // Same operating-tier gate the add route holds over installing: update/revert/policy are the same decision.
    const authorizeOperator = (context: OrpcContext): Promise<void> =>
        requireMaintainer(services, context.headers, "only a sandbox maintainer can do this");
    // Every id-addressed route that configures or runs an extension resolves here: a disabled one still renders its row,
    // one waiting for approval is not found until approved.
    const find = async (id: string): Promise<InstalledExtension> => {
        const extension = (await installedExtensions(services)).find((e) => e.id === id);
        if (extension === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "no extension with that id" });
        }
        return extension;
    };
    // For the routes that only read an extension's files, stop it, or delete it: one still waiting for approval too.
    const findAny = async (id: string): Promise<InstalledExtension> => {
        const inventory = await extensionInventory(services);
        const extension = [...inventory.extensions, ...inventory.pending].find((e) => e.id === id);
        if (extension === undefined) {
            throw new ORPCError("NOT_FOUND", { message: "no extension with that id" });
        }
        return extension;
    };
    // The pending row as the list sends it: the folder, and the powers a yes allows.
    const pendingRow = (extension: PendingExtension) => ({
        id: extension.id,
        dir: basename(extension.dir),
        manifest: extension.manifest,
        powers: extension.approval.powers,
        approvedBefore: extension.approval.approvedBefore,
        digest: extension.approval.digest,
    });
    // One row's `backend` field, only for a manifest with a server; the supervisor's state wins if present.
    // Otherwise the host's own state (starting/restarting/stopped) answers; a disabled extension reports nothing.
    const backendStateOf = (extension: InstalledExtension): Pick<ExtensionSummary, "backend"> => {
        if (extension.manifest.server === undefined || !extension.enabled) {
            return {};
        }
        const own = services.extensionBackend.statusOf(extension.id);
        // A running backend's own account of itself, when it said anything but ok: `failed` is an error like a failed
        // activation, `starting` and `degraded` are their own words, each with the sentence it gave.
        const health = own !== undefined && "health" in own ? own.health : undefined;
        if (own?.state === "running" && health !== undefined && health.state !== "ok") {
            const backend: NonNullable<ExtensionSummary["backend"]> = { state: health.state === "failed" ? "error" : health.state };
            return { backend: health.detail === undefined ? backend : { ...backend, detail: health.detail } };
        }
        if (own !== undefined) {
            return { backend: { state: own.state, ...(own.detail !== undefined ? { detail: own.detail } : {}) } };
        }
        const host = services.extensionBackend.status();
        return {
            backend: { state: host.state === "running" ? "stopped" : host.state, ...(host.detail !== undefined ? { detail: host.detail } : {}) },
        };
    };
    // Extension and declared process a process route addresses; an undeclared name answers NOT_FOUND.
    const processOf = async (
        id: string,
        name: string,
        lookup: (id: string) => Promise<InstalledExtension>,
    ): Promise<{ extension: InstalledExtension; process: ProcessContribution }> => {
        const extension = await lookup(id);
        const process = (extension.manifest.contributes?.processes ?? []).find((declared) => declared.name === name);
        if (process === undefined) {
            throw new ORPCError("NOT_FOUND", { message: `the extension declares no process "${name}"` });
        }
        return { extension, process };
    };
    return {
        list: i.list.handler(async () => {
            // Refreshes in the background if stale, never on this request's clock; the list updates when it lands.
            refreshUpdatesIfStale(services);
            const inventory = await extensionInventory(services);
            // One read for the whole list: each ledger is one file keyed by id, same shape for updates and policies.
            const usage = await readExtensionUsage(root);
            const updates = await readExtensionUpdateState(root);
            const policies = await readUpdatePolicies(root);
            // What each enabled extension declared that was refused at load: a listener another extension owns.
            const { refused } = await listenerOwnership(services);
            const summaryOf = async (extension: InstalledExtension): Promise<ExtensionSummary> => {
                const installed = extension.source === "installed";
                // A git-installed extension alone has a pinned HEAD; others use their source as a sentinel. Unabbreviated,
                // the form the registry pins and the capability stores: a short sha never equals a listing's ref, so
                // Browse offered an update for every install, forever.
                const commit = installed ? await services.git.fullHead(extensionDir(root, extension.id)) : extension.source;
                // Keyed by publisher.name like settings and the switch, surviving a git install's remove/re-add.
                const identity = extensionIdOf(extension.manifest);
                const observed = usage[identity];
                const lifecycle = installed ? await updateLifecycleOf(services, extension.id, identity, updates, policies) : undefined;
                const refusal = extension.enabled ? refused.get(extension.id) : undefined;
                return {
                    id: extension.id,
                    manifest: extension.manifest,
                    commit,
                    source: extension.source,
                    enabled: extension.enabled,
                    ...(ESSENTIAL_EXTENSIONS.has(identity) ? { essential: true } : {}),
                    // Absent, not empty, when unobserved: the row must tell never-exercised from exercised-but-unused.
                    ...(observed !== undefined && Object.keys(observed).length > 0 ? { usage: observed } : {}),
                    ...backendStateOf(extension),
                    ...opt("problems", refusal === undefined ? undefined : [refusal]),
                    ...lifecycle,
                    ...opt("dev", await devSummaryOf(extension)),
                    ...opt("revision", await workspaceRevisionOf(extension)),
                };
            };
            const extensions: ExtensionSummary[] = [];
            for (const extension of inventory.extensions) {
                extensions.push(await summaryOf(extension));
            }
            return {
                extensions,
                invalid: inventory.invalid,
                pending: inventory.pending.map(pendingRow),
                ...opt("updatesCheckedAt", updates.checkedAt),
                updateDefaults: resolveUpdateDefaults(policies),
            };
        }),
        create: i.create.handler(async ({ input, context }) => {
            const id = `${input.publisher}.${input.name}`;
            // "Already taken" fails two ways: an id collision leaves it unenumerable, never shadowing a baked one.
            // A directory collision is somebody's existing work, possibly mid-edit and already sitting in `invalid`.
            const inventory = await extensionInventory(services);
            if (inventory.extensions.some((extension) => extension.id === id)) {
                throw new ORPCError("CONFLICT", { message: `${id} is already installed here` });
            }
            const dir = join(workspaceExtensionsRoot(root), input.name);
            try {
                await writeWorkspaceExtension(dir, input.publisher, input.name);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                    throw error;
                }
                throw new ORPCError("CONFLICT", { message: `.intentic/config/workspace-extensions/${input.name} already exists` });
            }
            // Same ping a workspace file write sends: this is the owner's edit, made on their behalf.
            services.history.notifyUserWrite();
            // A person creating one approves the scaffold as written; a machine credential's creation waits like any folder.
            const written = (await extensionInventory(services)).pending.find((extension) => extension.id === id);
            const byOperator = await authorizeOperator(context).then(
                () => true,
                () => false,
            );
            if (written !== undefined && byOperator) {
                await approveExtension(services.config.historyRoot, id, written.manifest);
            }
            return { id, dir: `.intentic/config/workspace-extensions/${input.name}` };
        }),
        // The install moment a workspace folder never had, for the powers the owner was shown: a mismatch is a change made
        // while they read, refused rather than approved unseen.
        approve: i.approve.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only the owner or a maintainer can let an extension run");
            const extension = (await extensionInventory(services)).pending.find((entry) => entry.id === input.id);
            if (extension === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no workspace extension with that id is waiting for approval" });
            }
            if (extension.approval.digest !== input.digest) {
                throw new ORPCError("CONFLICT", { message: "the powers it declares changed since they were shown, read them again" });
            }
            // Converges the way switching one on does: its processes now, its gateway and backend on the new set.
            await approveAndConverge(services, [extension]);
            return { ok: true } as const;
        }),
        // A read, ungated: knowing what a removal would cost is not itself a change, and the refusal for an extension
        // that can't be removed is part of the answer rather than an error.
        removalPlan: i.removalPlan.handler(async ({ input }) => planExtensionRemoval(services, await findAny(input.id))),
        // Gated like install: this deletes code, connections and the credentials configured against them.
        remove: i.remove.handler(async ({ input, context }) => {
            await authorizeOperator(context);
            const extension = await findAny(input.id);
            const plan = await planExtensionRemoval(services, extension);
            if (plan.blocked !== undefined) {
                throw new ORPCError("PRECONDITION_FAILED", { message: plan.blocked });
            }
            const removed = await removeExtension(services, extension);
            return { ok: true, connections: [...removed.connections], ...(removed.rebuildNeeded ? { rebuildNeeded: true } : {}) } as const;
        }),
        settings: i.settings.handler(async ({ input }) => {
            const { manifest } = await find(input.id);
            const declared = manifest.contributes?.settings ?? [];
            const secretKeys = new Set(declared.filter((setting) => setting.secret === true).map((setting) => setting.key));
            const stored = (await readAllExtensionSettings(root, services.extensionSecretVault))[extensionIdOf(manifest)] ?? {};
            // Strip secret values from the wire; report which secret keys hold a value so the UI can show "set".
            const settings: Record<string, string | number | boolean> = {};
            const secretsSet: string[] = [];
            for (const [key, value] of Object.entries(stored)) {
                if (secretKeys.has(key)) {
                    if (value !== "") {
                        secretsSet.push(key);
                    }
                } else {
                    settings[key] = value;
                }
            }
            return { settings, secretsSet };
        }),
        setSettings: i.setSettings.handler(async ({ input }) => {
            const { manifest } = await find(input.id);
            // Only declared keys persist; the manifest is the schema, the honesty rule views/commands also follow.
            const declared = manifest.contributes?.settings ?? [];
            const secretKeys = new Set(declared.filter((setting) => setting.secret === true).map((setting) => setting.key));
            const declaredKeys = new Set(declared.map((setting) => setting.key));
            const undeclared = Object.keys(input.settings).filter((key) => !declaredKeys.has(key));
            if (undeclared.length > 0) {
                throw new ORPCError("BAD_REQUEST", { message: `undeclared setting keys: ${undeclared.join(", ")}` });
            }
            const stored = (await readAllExtensionSettings(root, services.extensionSecretVault))[extensionIdOf(manifest)] ?? {};
            const next = settingsAfter(stored, input, declaredKeys, secretKeys);
            // Split lands here: secret values go to the vault, the rest to the file; `next` holds rehydrated values.
            await writeExtensionSettings(root, services.extensionSecretVault, extensionIdOf(manifest), next, secretKeys, (id, keys) =>
                services.logger.warn(`extension settings: "${id}" declares ${keys.join(`, `)} secret but stores a non-string`),
            );
            return { ok: true } as const;
        }),
        recordUsage: i.recordUsage.handler(async ({ input }) => {
            await recordUsageReports(services, input.reports);
            return { ok: true } as const;
        }),
        readiness: i.readiness.handler(async ({ input }) => {
            const extension = await findAny(input.id);
            const usage = (await readExtensionUsage(root))[extensionIdOf(extension.manifest)];
            // Extension's directory: where it sits for workspace/baked, or the checkout for a git install.
            const checks = await extensionReadiness(extension, satisfiesEngines(extension.manifest.engines.intentic, extensionApiVersion), usage);
            return { checks };
        }),
        checkUpdates: i.checkUpdates.handler(async () => {
            try {
                return { ok: true, checkedAt: await checkExtensionUpdates(services) } as const;
            } catch (error) {
                if (error instanceof RegistryUnreachableError) {
                    throw new ORPCError("BAD_GATEWAY", { message: error.message });
                }
                throw error;
            }
        }),
        updatePreview: i.updatePreview.handler(async ({ input }) => {
            try {
                const preview = await previewExtensionUpdate(services, input.id, input.ref);
                return { ...preview, modelRoles: [...preview.modelRoles] };
            } catch (error) {
                throw new ORPCError("BAD_REQUEST", { message: errorMessage(error) });
            }
        }),
        // Update/revert change code against the owner's repos and credentials; gated like install, skipped loopback.
        applyUpdate: i.applyUpdate.handler(async ({ input, context }) => {
            await authorizeOperator(context);
            try {
                const applied = await applyExtensionUpdate(services, input.id, input.ref);
                return { ok: true, ref: applied.ref, ...(applied.rebuildNeeded ? { rebuildNeeded: true } : {}) } as const;
            } catch (error) {
                throw new ORPCError("BAD_REQUEST", { message: errorMessage(error) });
            }
        }),
        revert: i.revert.handler(async ({ input, context }) => {
            await authorizeOperator(context);
            try {
                const reverted = await revertExtensionUpdate(services, input.id);
                return { ok: true, ref: reverted.ref } as const;
            } catch (error) {
                throw new ORPCError("BAD_REQUEST", { message: errorMessage(error) });
            }
        }),
        // Decides what may happen unattended; gated for the same reason as the verbs above.
        setUpdatePolicy: i.setUpdatePolicy.handler(async ({ input, context }) => {
            await authorizeOperator(context);
            const extension = await find(input.id);
            if (extension.source !== "installed") {
                throw new ORPCError("PRECONDITION_FAILED", { message: "only a git-installed extension has an update lifecycle" });
            }
            const identity = extensionIdOf(extension.manifest);
            await writeUpdatePolicy(root, identity, { ...opt("updates", input.updates), ...opt("advisories", input.advisories) });
            // An update already waiting is looked at again under the answer it now has, not at the next check.
            takeWaitingUpdates(services, [identity]);
            return { ok: true } as const;
        }),
        // The sandbox's answer for every extension without one of its own; the same gate as one extension's.
        setUpdateDefaults: i.setUpdateDefaults.handler(async ({ input, context }) => {
            await authorizeOperator(context);
            await writeUpdateDefaults(root, input.updates);
            takeWaitingUpdates(services);
            return { ok: true } as const;
        }),
        setEnabled: i.setEnabled.handler(async ({ input }) => {
            const extension = await find(input.id);
            // Switch is fixed for a surface whose engine runs regardless: the scheduler fires with nothing to stop it.
            // The tab draws these switches as fixed; this refusal backstops a caller that skipped it.
            if (!input.enabled && ESSENTIAL_EXTENSIONS.has(extensionIdOf(extension.manifest))) {
                throw new ORPCError("BAD_REQUEST", {
                    message: `${extensionIdOf(extension.manifest)} is the control surface for an engine that runs regardless, it cannot be switched off`,
                });
            }
            const sayOff = input.enabled ? undefined : await sourceOffSayer(services, extension);
            await writeExtensionEnablement(root, extensionIdOf(extension.manifest), input.enabled);
            await sayOff?.();
            // Only declared processes land now; everything else the switch reaches rebuilds on its own cadence.
            // The tab states which of those an extension has, rather than leave the delay to be discovered.
            if (input.enabled) {
                await startAutoStartProcesses(services, extension);
            } else {
                for (const process of extension.manifest.contributes?.processes ?? []) {
                    services.serviceProcesses.stop(extensionProcessKey(input.id, process.name));
                }
            }
            // A listener gateway is wanted only while its provider is: an enabled automation, a connected capability.
            void reconcileListenerProcesses(services);
            // Backend converges the same way: the host restarts on the new set, so /x stops answering now, not later.
            services.extensionBackend.restart();
            return { ok: true } as const;
        }),
        processStatus: i.processStatus.handler(async ({ input }) => {
            const { process } = await processOf(input.id, input.name, findAny);
            const key = extensionProcessKey(input.id, input.name);
            const service = services.serviceProcesses.statusOf(key);
            const url = process.preview === true ? previewUrl(key, zone, sandboxId) : undefined;
            return {
                name: input.name,
                running: service?.state === "running",
                ...(service !== undefined ? { port: service.port, restarts: service.restarts } : {}),
                ...(service?.lastExitCode !== undefined ? { lastExitCode: service.lastExitCode } : {}),
                ...(url !== undefined ? { previewUrl: url } : {}),
            };
        }),
        processStart: i.processStart.handler(async ({ input }) => {
            const { extension, process } = await processOf(input.id, input.name, find);
            // Stop/status stay reachable while disabled (a lingering process needs killing); starting one would not.
            if (!extension.enabled) {
                throw new ORPCError("PRECONDITION_FAILED", { message: "the extension is disabled" });
            }
            // autoStart skips a runtime-less extension silently; a button press gets the reason, not a respawn loop.
            if (await extensionRuntimeAbsent(extension)) {
                throw new ORPCError("PRECONDITION_FAILED", { message: `this extension's code is ${RUNTIME_ABSENT_DETAIL}` });
            }
            await startExtensionProcess(services, extension, process);
            return { ok: true } as const;
        }),
        processStop: i.processStop.handler(async ({ input }) => {
            await processOf(input.id, input.name, findAny);
            services.serviceProcesses.stop(extensionProcessKey(input.id, input.name));
            return { ok: true } as const;
        }),
        // Dev mode: an install served from a source checkout (extension-dev.routes.ts).
        ...createExtensionDevRoutes(services),
    };
};
