import { join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { extensionApiVersion, satisfiesEngines } from "@intentic/extension-api/protocol";
import { diffPowers, extensionIdOf, type ModelRoleContribution, type PowersDiff } from "@intentic/extension-manifest";
import { isShaPinned, OFFICIAL_REGISTRY_URL, type RegistryEntry } from "@intentic/registry";
import {
    type ExtensionAdvisory,
    ExtensionAdvisorySchema,
    ExtensionHealthSchema,
    type ExtensionUpdate,
    type ExtensionUpdatePolicy,
    ExtensionUpdateSchema,
} from "@intentic/sandbox-contract/schemas/extension-updates";
import type { ExtensionConfig } from "@intentic/sandbox-contract/schemas/git-installs";
import { z } from "zod";
import { capabilityCtx } from "../capabilities/capability.js";
import { extensionDir, extensionRootOf, extensionsRoot, parseExtensionManifest, readExtensionManifest } from "../capabilities/extension-dirs.js";
import { cloneAuth, previousDir, withCheckoutLock } from "../capabilities/git-checkout.js";
import { browseMarketplace } from "../capabilities/marketplace.js";
import { registry } from "../capabilities/registry.js";
import type { Services } from "../composition.js";
import { rebuildNeeded } from "../environment/overlay.js";
import { defineDocument } from "../store/evolution/documents.js";
import type { JsonFile } from "../store/json-file.js";
import { openDocument } from "../store/open-document.js";
import { stateRelPath } from "../state-paths.js";
import { opt } from "../opt.js";
import { forgetUpdatePolicy, policyOf, readUpdatePolicies } from "./extension-update-policy.js";
import { prepareAgentReview } from "./extension-update-review.js";
import { readExtensionEnablement, writeExtensionEnablement } from "../capabilities/extension-inventory/extension-enablement.js";
import { EARLY_PROBE_MS, FINAL_PROBE_MS, type HealthVerdicts, scheduleHealthProbes } from "./extension-health.js";
import { reconcileListenerProcesses, startAutoStartProcesses, stopExtensionProcesses } from "./extension-processes.js";
import { installedExtensions } from "../capabilities/extension-inventory/installed-extensions.js";

// Update lifecycle for git-installed extensions; five verbs share one fact base:
// - check: compares the installed sha against the registry; a differing row is an update, a blocked row is an advisory.
// - preview: stages the offered sha in a throwaway clone and reports the version and powers diff.
// - apply: re-clone, validate, quiesce, swap (keeping the old checkout one back), restart, health-watch.
// - revert: swaps the kept-previous checkout back; symmetric, so reverting a revert is redo.
// - watch: probes for a minute after a swap that the new version actually came up.
// Unattended by default: a release its registry admitted that asks for no new powers and fits this app is taken by
// itself (the `auto` answer, the sandbox default unless the owner says otherwise); anything else waits for a person.
// An advisory's only automatic action is disabling, which reverses with a click.

// State: .intentic/records/extension-updates.json, keyed by the manifest identity, so records survive a remove/re-add.

const RecordSchema = z.object({
    update: ExtensionUpdateSchema.optional(),
    advisory: ExtensionAdvisorySchema.optional(),
    health: ExtensionHealthSchema.optional(),
    healthWatch: z.object({ id: z.string(), autoRevert: z.boolean() }).optional(),
    // Why the automatic step left the recorded update to a person: `review` (it asks for new powers or a newer app,
    // which no later pass changes for the same commit) or `failed` (taking it broke, so the next pass tries again).
    // Absent: never attempted, which the next pass under `auto` does. Dropped with the update it is about.
    autoHeld: z.enum(["review", "failed"]).optional(),
});
type UpdateRecord = z.infer<typeof RecordSchema>;
const StateSchema = z.object({ checkedAt: z.string().optional(), extensions: z.record(z.string(), RecordSchema) });
type UpdateState = z.infer<typeof StateSchema>;

export const extensionUpdatesDocument = defineDocument({ path: stateRelPath(".intentic/records/extension-updates.json"), schema: StateSchema });

const stateFile = (root: string): JsonFile<UpdateState> =>
    openDocument(extensionUpdatesDocument, join(root, extensionUpdatesDocument.path), { fallback: () => ({ extensions: {} }) });

export const readExtensionUpdateState = async (root: string): Promise<UpdateState> => stateFile(root).read();

const patchRecord = async (root: string, identity: string, patch: (record: UpdateRecord) => UpdateRecord | undefined): Promise<void> => {
    await stateFile(root).update((state) => {
        const next = { ...state.extensions };
        const patched = patch(next[identity] ?? {});
        if (patched === undefined || Object.keys(patched).length === 0) {
            delete next[identity];
        } else {
            next[identity] = patched;
        }
        return { ...state, extensions: next };
    });
};

// Both update-lifecycle ledgers for one extension. Records survive a remove/re-add on purpose (the comment at the top
// of this file); removal is the one act that means the identity itself is going, so they go with it.
export const forgetUpdateState = async (root: string, identity: string): Promise<void> => {
    await patchRecord(root, identity, () => undefined);
    await forgetUpdatePolicy(root, identity);
};

// Installed side of the comparison: every extension-kind capability whose checkout still parses.

interface InstalledTarget {
    readonly id: string;
    readonly config: ExtensionConfig;
    readonly identity: string;
    readonly version: string;
    // The commit actually checked out, which is what runs. Usually config.ref, but a hand-edited capabilities.json
    // moves the ref without re-cloning, and comparing that ref would hide the update the checkout still needs.
    readonly ref: string;
}

const registryOf = ({ config }: InstalledTarget): string => config.registry ?? OFFICIAL_REGISTRY_URL;

const installedTargets = async (services: Services): Promise<InstalledTarget[]> => {
    const targets: InstalledTarget[] = [];
    for (const capability of await services.capabilities.list()) {
        if (capability.kind !== "extension") {
            continue;
        }
        const config = capability.config;
        const dir = extensionDir(services.workspace.root, capability.id);
        const manifest = await readExtensionManifest(extensionRootOf(dir, config.path));
        // A rotted checkout has no identity to compare under; the capability row already reports that state.
        if (manifest !== undefined) {
            const ref = await services.git.fullHead(dir).catch(() => config.ref);
            targets.push({ id: capability.id, config, identity: extensionIdOf(manifest), version: manifest.version, ref });
        }
    }
    return targets;
};

// The kept one-back checkout's identity, for the list row's "Revert to previous version" affordance.
export const previousVersionOf = async (services: Services, id: string): Promise<{ ref: string; version?: string } | undefined> => {
    const dir = previousDir(extensionsRoot(services.workspace.root), id);
    const capability = await services.capabilities.get(id);
    const manifest = await readExtensionManifest(extensionRootOf(dir, capability?.kind === "extension" ? capability.config.path : undefined));
    if (manifest === undefined) {
        return undefined;
    }
    try {
        return { ref: await services.git.fullHead(dir), version: manifest.version };
    } catch (error) {
        services.logger.warn({ err: error, extension: id }, "extension update: the previous version's commit could not be read");
        return undefined;
    }
};

// What every verb starts from: the install, what is checked out for it now, and the update its record holds.
const installOf = async (services: Services, id: string) => {
    const capability = await services.capabilities.get(id);
    if (capability?.kind !== "extension") {
        throw new Error("no installed extension with that id");
    }
    const { config } = capability;
    const root = services.workspace.root;
    const manifest = await readExtensionManifest(extensionRootOf(extensionDir(root, id), config.path));
    const identity = manifest === undefined ? undefined : extensionIdOf(manifest);
    const recorded = identity === undefined ? undefined : (await readExtensionUpdateState(root)).extensions[identity]?.update;
    return { config, manifest, identity, recorded };
};

// Preview: what a click would approve, answered from a throwaway clone of the offered sha.

export interface UpdatePreview {
    readonly ref: string;
    readonly version: string;
    readonly installedVersion: string;
    readonly engines: string;
    readonly compatible: boolean;
    readonly powers: PowersDiff;
    readonly modelRoles: ModelRoleContribution[];
}

// Resolves which sha/pointer an update verb targets: an explicit ref wins, else the recorded update.
// Uses the recorded url/path only when they match that ref; otherwise falls back to the install's own pointer.
const resolveTarget = (
    config: ExtensionConfig,
    recorded: ExtensionUpdate | undefined,
    refOverride: string | undefined,
): { ref: string; url: string; path: string | undefined } => {
    const ref = refOverride ?? recorded?.ref;
    if (ref === undefined) {
        throw new Error("no update is recorded for this extension: pass the commit sha to update to");
    }
    const fromRecord = recorded !== undefined && recorded.ref === ref;
    return { ref, url: fromRecord ? recorded.url : config.url, path: fromRecord ? (recorded.path ?? undefined) : config.path };
};

export const previewExtensionUpdate = async (services: Services, id: string, refOverride?: string): Promise<UpdatePreview> => {
    const { config, manifest: installed, recorded } = await installOf(services, id);
    const target = resolveTarget(config, recorded, refOverride);
    // Same throwaway-clone trade the registry browse makes: cloned, read, removed either way.
    const parent = extensionsRoot(services.workspace.root);
    const tmpName = `.${id}.preview`;
    const tmp = join(parent, tmpName);
    await services.files.mkdir(parent);
    await services.files.remove(tmp);
    try {
        // Read as the install was: its own token, else the GitHub or GitLab card it reads with.
        await services.git.clone(parent, tmpName, target.url, await cloneAuth(services.capabilities, { url: target.url, token: config.token, gitConnection: config.gitConnection }));
        await services.git.checkout(tmp, target.ref);
        const parsed = await parseExtensionManifest(extensionRootOf(tmp, target.path));
        if ("error" in parsed) {
            throw new Error(`the offered commit is not an installable extension: ${parsed.error}`);
        }
        return {
            ref: target.ref,
            version: parsed.manifest.version,
            installedVersion: installed?.version ?? "unknown",
            engines: parsed.manifest.engines.intentic,
            compatible: satisfiesEngines(parsed.manifest.engines.intentic, extensionApiVersion),
            powers: diffPowers(installed, parsed.manifest),
            modelRoles: [...(parsed.manifest.contributes?.modelRoles ?? [])],
        };
    } finally {
        await services.files.remove(tmp);
    }
};

// Apply: the transaction, one at a time per id; a second click while one runs is refused rather than queued behind it,
// and the clone itself is serialized per checkout with every other path that swaps it (git-checkout.ts).

const applying = new Set<string>();

const exclusively = async <T>(id: string, refusal: string, swap: () => Promise<T>): Promise<T> => {
    if (applying.has(id)) {
        throw new Error(`"${id}" is ${refusal}: wait for it to finish`);
    }
    applying.add(id);
    try {
        return await swap();
    } finally {
        applying.delete(id);
    }
};

// Post-swap seam, as the add route runs it: processes restart, the backend reloads, gateways converge.
const bringUp = async (services: Services, id: string): Promise<void> => {
    const now = (await installedExtensions(services)).find((extension) => extension.id === id);
    if (now?.enabled === true) {
        await startAutoStartProcesses(services, now);
    }
    services.extensionBackend.restart();
    void reconcileListenerProcesses(services);
};

export const applyExtensionUpdate = (
    services: Services,
    id: string,
    refOverride?: string,
    options?: { readonly autoRevert?: boolean; readonly automatic?: boolean },
): Promise<{ ref: string; rebuildNeeded: boolean }> =>
    exclusively(id, "already updating", async () => {
        const root = services.workspace.root;
        const { config, identity, recorded } = await installOf(services, id);
        // What ran before, read off the checkout for the same reason installedTargets does.
        const fromRef = await services.git.fullHead(extensionDir(root, id)).catch(() => config.ref);
        const { ref, url, path } = resolveTarget(config, recorded, refOverride);
        const { path: _path, ...rest } = config;
        const nextConfig: ExtensionConfig = { ...rest, url, ref, ...opt("path", path) };
        // The handler owns stage → validate → quiesce → swap; a throw leaves the old version live, running.
        for await (const line of registry.extension.apply(capabilityCtx(services), id, nextConfig)) {
            void line;
        }
        await services.capabilities.upsert({ id, kind: "extension", config: nextConfig });
        await bringUp(services, id);
        const rebuild =
            (await rebuildNeeded(services)) &&
            (await services.environmentSources.capabilityFragments({ id, kind: "extension", config: nextConfig })).length > 0;
        if (identity !== undefined) {
            // The recorded update is spent the moment the pinned sha matches it; the health watch takes over.
            await patchRecord(root, identity, (record) => {
                const { update, autoHeld: _held, ...kept } = record;
                return update !== undefined && update.ref !== ref ? record : kept;
            });
            await watchExtensionHealth(services, id, identity, fromRef, options?.autoRevert === true, options?.automatic === true);
        }
        return { ref, rebuildNeeded: rebuild };
    });

// Revert: swaps the kept-previous checkout back; symmetric, so reverting a revert is redo and nothing is ever deleted.

export const revertExtensionUpdate = (services: Services, id: string): Promise<{ ref: string }> =>
    exclusively(id, "mid-update", async () => {
        const root = services.workspace.root;
        const { config } = await installOf(services, id);
        const parent = extensionsRoot(root);
        // Under the checkout's lock, so a re-clone this file's guard does not see (an add, a secret rotation) cannot swap
        // the same dirs while these move.
        const { previousManifest, previousRef } = await withCheckoutLock(parent, id, async () => {
            const previous = previousDir(parent, id);
            const kept = await readExtensionManifest(extensionRootOf(previous, config.path));
            if (kept === undefined) {
                throw new Error("there is no previous version to revert to");
            }
            const keptRef = await services.git.fullHead(previous);
            // Quiesce the running version's declared processes before its directory moves out from under them.
            const live = extensionDir(root, id);
            const current = await readExtensionManifest(extensionRootOf(live, config.path));
            stopExtensionProcesses(services, id, current);
            const parking = join(parent, `.${id}.reverting`);
            await services.files.remove(parking);
            await services.files.move(live, parking);
            try {
                await services.files.move(previous, live);
            } catch (error) {
                // Put the displaced version back before failing: a revert must never end with no live checkout.
                await services.files.move(parking, live);
                throw error;
            }
            await services.files.move(parking, previous);
            return { previousManifest: kept, previousRef: keptRef };
        });
        await services.capabilities.upsert({ id, kind: "extension", config: { ...config, ref: previousRef } });
        await bringUp(services, id);
        // Clears the health record; the next check re-lists the sha as an ordinary update instead of an alarm.
        await patchRecord(root, extensionIdOf(previousManifest), ({ health: _health, healthWatch: _watch, ...rest }) => rest);
        return { ref: previousRef };
    });

// Health: for a minute after a swap, extension-health.ts checks that what the new version declared actually came up.
const healthVerdicts = (services: Services): HealthVerdicts => ({
    watching: async (identity, at) => {
        const health = (await readExtensionUpdateState(services.workspace.root)).extensions[identity]?.health;
        return health?.state === "watching" && health.at === at;
    },
    // A verdict keeps saying the swap was unattended: the drawer reads that off whichever health record is current.
    record: (identity, health) =>
        patchRecord(services.workspace.root, identity, ({ health: previous, healthWatch: _watch, ...rest }) =>
            health === undefined ? rest : { ...rest, health: previous?.automatic === true ? { ...health, automatic: true } : health },
        ),
    revert: revertExtensionUpdate,
});

// Resolves once the watch is on disk; timers can be rebuilt from that record after a crash.
const watchExtensionHealth = async (
    services: Services,
    id: string,
    identity: string,
    fromRef: string,
    autoRevert: boolean,
    automatic: boolean,
): Promise<void> => {
    const at = new Date().toISOString();
    await patchRecord(services.workspace.root, identity, (record) => ({
        ...record,
        health: { state: "watching", fromRef, at, ...(automatic ? { automatic: true } : {}) },
        healthWatch: { id, autoRevert },
    }));
    scheduleHealthProbes(services, healthVerdicts(services), { id, identity, fromRef, at, autoRevert });
};

// A verdict that a version still installed came up broken, judged again: what broke it may not outlive the daemon that
// saw it, and nothing else would take the verdict back. Without a revert, which was decided when it was first judged.
const judgedAgain = async (root: string, identity: string, record: UpdateRecord): Promise<UpdateRecord> => {
    if (record.health?.state !== "unhealthy" || record.health.autoReverted === true) {
        return record;
    }
    const { detail: _detail, ...health } = record.health;
    const watch = { ...health, state: "watching" as const, at: new Date().toISOString() };
    await patchRecord(root, identity, (current) => ({ ...current, health: watch }));
    return { ...record, health: watch };
};

/**
 * At boot, after extension startup: every unfinished watch gets both probes back, including its revert path, and every
 * version left installed as broken is watched again.
 */
export const resumeExtensionHealthWatches = async (services: Services, earlyMs = EARLY_PROBE_MS, finalMs = FINAL_PROBE_MS): Promise<void> => {
    const state = await readExtensionUpdateState(services.workspace.root);
    const targets = await installedTargets(services);
    for (const [identity, recorded] of Object.entries(state.extensions)) {
        const record = await judgedAgain(services.workspace.root, identity, recorded);
        if (record.health?.state !== "watching") {
            continue;
        }
        const id = record.healthWatch?.id ?? targets.find((target) => target.identity === identity)?.id;
        if (id === undefined) {
            await patchRecord(services.workspace.root, identity, ({ health: _health, healthWatch: _watch, ...rest }) => rest);
            continue;
        }
        // Older records predate the saved decision; they get a verdict but never gain permission to revert.
        const watch = { id, identity, fromRef: record.health.fromRef, at: record.health.at, autoRevert: record.healthWatch?.autoRevert === true };
        scheduleHealthProbes(services, healthVerdicts(services), watch, earlyMs, finalMs);
    }
};

// Auto rung's gates: the release must not be the one this install was just taken back from, must fit this app and must
// ask for no power the installed version was not given. Any release its registry admitted passes otherwise, listed or
// verified: admission is the review an owner who chose automatic updates relies on, and the health watch takes back one
// that comes up broken. Answers why the release waits for a person, or undefined.
const waitsFor = async (services: Services, id: string, update: ExtensionUpdate): Promise<string | undefined> => {
    if ((await previousVersionOf(services, id))?.ref === update.ref) {
        return "it was installed before and taken back to the version running now";
    }
    const { compatible, engines, powers } = await previewExtensionUpdate(services, id, update.ref);
    if (!compatible) {
        return `it asks for app ${engines}; this app is ${extensionApiVersion}`;
    }
    return powers.added.length > 0 ? `it asks for powers the installed version didn't: ${powers.added.join("; ")}` : undefined;
};

const autoUpdate = async (services: Services, target: InstalledTarget, update: ExtensionUpdate): Promise<void> => {
    if (applying.has(target.id)) {
        // Already being taken, by a press or an earlier pass; whichever finishes spends the record.
        return;
    }
    let needsReview: string | undefined;
    let autoHeld: UpdateRecord["autoHeld"] = "review";
    try {
        needsReview = await waitsFor(services, target.id, update);
        if (needsReview === undefined) {
            await applyExtensionUpdate(services, target.id, update.ref, { autoRevert: true, automatic: true });
            return;
        }
    } catch (error) {
        needsReview = `auto-update failed: ${errorMessage(error)}`;
        autoHeld = "failed";
    }
    await patchRecord(services.workspace.root, target.identity, (record) =>
        record.update?.ref === update.ref ? { ...record, update: { ...record.update, needsReview }, autoHeld } : record,
    );
};

// After the owner turns automatic updates on (for one extension or as the sandbox's default): every update already
// waiting under an automatic answer is looked at again now, holds included, since the answer they were held under has
// changed. Runs in the background; the route that changed the answer does not wait for clones.
export const takeWaitingUpdates = (services: Services, identities?: readonly string[]): void => {
    void (async () => {
        try {
            const root = services.workspace.root;
            const [targets, state, policies] = await Promise.all([installedTargets(services), readExtensionUpdateState(root), readUpdatePolicies(root)]);
            for (const target of targets) {
                const update = state.extensions[target.identity]?.update;
                const asked = identities === undefined || identities.includes(target.identity);
                if (update !== undefined && asked && policyOf(policies, target.identity).updates === "auto") {
                    await autoUpdate(services, target, update);
                }
            }
        } catch (error) {
            services.logger.warn({ err: error }, "extension update: taking waiting updates failed");
        }
    })();
};

// STALE_MS bounds a page-view refresh; CHECK_INTERVAL_MS is the ceiling for a sandbox nobody opens.
const STALE_MS = 6 * 60 * 60 * 1000;
// As often as the staleness floor: an update that takes itself should land the same day it is listed.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const inFlight = new SingleFlight<string, string>();

// The update a registry row offers, keeping what an earlier pass learned about the same commit.
const offeredUpdate = (
    row: RegistryEntry,
    install: { readonly ref: string; readonly url: string; readonly path?: string | undefined },
    registryUrl: string,
    known: ExtensionUpdate | undefined,
    now: string,
): ExtensionUpdate => ({
    ref: install.ref,
    ...opt("version", row.version),
    url: install.url,
    ...opt("path", install.path),
    trust: row.trust === "verified" ? "verified" : "listed",
    ...opt("securityFix", row.securityFix === true ? true : undefined),
    registry: registryUrl,
    at: known?.at ?? now,
    ...opt("needsReview", known?.needsReview),
    ...opt("review", known?.review),
});

// Whether a pass acts on an offer: a new commit gets whatever its answer does. One already recorded is taken under
// `auto` unless it was held for review: never attempted (the answer changed since) or failed (try again).
const actsOn = (known: boolean, policy: ExtensionUpdatePolicy["updates"], held: UpdateRecord["autoHeld"]): boolean =>
    !known || (policy === "auto" && held !== "review");

// Thrown by a check pass once everything reachable is recorded; names each registry it could not read and why.
export class RegistryUnreachableError extends Error {
    constructor(unreached: readonly string[]) {
        super(`could not reach ${unreached.join(", ")}: its extensions keep what the last check found`);
        this.name = "RegistryUnreachableError";
    }
}

// One pass: reads every registry an installed extension resolves to (one clone per registry, not per extension).
// Folds each row into an update/advisory record. Unreachable keeps previous records and fails the pass once the rest
// is recorded, so a check that could not look never answers as all-clear; delisted clears them.
export const checkExtensionUpdates = (services: Services): Promise<string> => {
    const root = services.workspace.root;
    return inFlight.run(root, async (): Promise<string> => {
        const now = new Date().toISOString();
        // What each registry that answered says of an identity; one missing here was not looked up.
        const rows = new Map<string, RegistryEntry | undefined>();
        const unreached: string[] = [];
        for (const [registryUrl, group] of Map.groupBy(await installedTargets(services), registryOf)) {
            try {
                const market = await browseMarketplace(services, registryUrl);
                for (const target of group) {
                    rows.set(
                        target.identity,
                        market.plugins.find((entry) => entry.kind === "extension" && entry.name === target.identity),
                    );
                }
            } catch (error) {
                services.logger.warn({ err: error, registry: registryUrl }, "extension update check: registry unreachable");
                unreached.push(`${registryUrl} (${errorMessage(error)})`);
            }
        }
        // Read again: an update pressed while the registries answered moved its checkout, and is not offered a second time.
        const targets = await installedTargets(services);
        const policies = await readUpdatePolicies(root);
        const enablement = await readExtensionEnablement(root);
        const advisoriesToEnforce: InstalledTarget[] = [];
        const updatesToAct: { target: InstalledTarget; update: ExtensionUpdate; policy: ExtensionUpdatePolicy["updates"] }[] = [];
        await stateFile(root).update((state) => {
            const next: UpdateState["extensions"] = {};
            for (const target of targets) {
                const previous = state.extensions[target.identity] ?? {};
                if (!rows.has(target.identity)) {
                    next[target.identity] = previous;
                    continue;
                }
                const row = rows.get(target.identity);
                const record: UpdateRecord = { ...opt("health", previous.health), ...opt("healthWatch", previous.healthWatch) };
                const registryUrl = registryOf(target);
                if (row?.trust === "blocked") {
                    const reason = row.trustReason ?? "blocked by its registry, which recorded no reason";
                    const advisory: ExtensionAdvisory = {
                        reason,
                        registry: registryUrl,
                        at: previous.advisory?.reason === reason ? previous.advisory.at : now,
                        autoDisabled: previous.advisory?.autoDisabled === true,
                    };
                    record.advisory = advisory;
                    if (policyOf(policies, target.identity).advisories === "auto-disable" && enablement[target.identity] !== false) {
                        advisoriesToEnforce.push(target);
                    }
                } else if (
                    row?.admitted === true &&
                    isShaPinned(row.install) &&
                    row.install?.ref !== undefined &&
                    row.install.ref !== target.ref
                ) {
                    const known = previous.update?.ref === row.install.ref ? previous.update : undefined;
                    const update = offeredUpdate(row, { ...row.install, ref: row.install.ref }, registryUrl, known, now);
                    record.update = update;
                    const held = known === undefined ? undefined : previous.autoHeld;
                    if (held !== undefined) {
                        record.autoHeld = held;
                    }
                    const policy = policyOf(policies, target.identity).updates;
                    if (actsOn(known !== undefined, policy, held)) {
                        updatesToAct.push({ target, update, policy });
                    }
                }
                if (Object.keys(record).length > 0) {
                    next[target.identity] = record;
                }
            }
            return { checkedAt: now, extensions: next };
        });
        // Runs after the state write; a crash between the two leaves a re-derivable record (mirrors setEnabled(false)).
        for (const target of advisoriesToEnforce) {
            await writeExtensionEnablement(root, target.identity, false);
            const manifest = await readExtensionManifest(extensionRootOf(extensionDir(root, target.id), target.config.path));
            stopExtensionProcesses(services, target.id, manifest);
            await patchRecord(root, target.identity, (record) =>
                record.advisory === undefined ? record : { ...record, advisory: { ...record.advisory, autoDisabled: true } },
            );
            services.logger.warn({ extension: target.identity }, "extension advisory: blocked by its registry, disabled");
        }
        if (advisoriesToEnforce.length > 0) {
            void reconcileListenerProcesses(services);
            services.extensionBackend.restart();
        }
        for (const { target, update, policy } of updatesToAct) {
            if (policy === "auto") {
                await autoUpdate(services, target, update);
            } else if (policy === "agent") {
                prepareAgentReview(services, target, update, (identity, patch) =>
                    patchRecord(root, identity, (record) => {
                        const next = patch(record.update);
                        return next === record.update ? record : { ...record, ...opt("update", next) };
                    }),
                );
            }
        }
        if (unreached.length > 0) {
            throw new RegistryUnreachableError(unreached);
        }
        return now;
    });
};

// Called on every list read: a fresh state answers instantly; a stale one refreshes in the background, no waiting.
export const refreshUpdatesIfStale = (services: Services): void => {
    void (async () => {
        const state = await readExtensionUpdateState(services.workspace.root);
        const checkedAt = state.checkedAt === undefined ? undefined : Date.parse(state.checkedAt);
        if (checkedAt === undefined || Number.isNaN(checkedAt) || Date.now() - checkedAt > STALE_MS) {
            await checkExtensionUpdates(services);
        }
    })().catch((error: unknown) => services.logger.warn({ err: error }, "extension update check failed"));
};

// Boot wiring (bootstrap/version-watches.ts): one check shortly after boot, delayed to avoid the boot path's own git work, then every six hours.
// The list-read staleness refresh above is the floor for a sandbox somebody is actually looking at.
export const startExtensionUpdateWatch = (services: Services): { stop: () => void } => {
    const initial = setTimeout(() => refreshUpdatesIfStale(services), 60_000);
    initial.unref();
    // allow(product-polling): a wall-clock schedule against registries that push nothing; the list read's staleness refresh is the floor for a sandbox somebody looks at.
    const timer = setInterval(
        () => void checkExtensionUpdates(services).catch((error: unknown) => services.logger.warn({ err: error }, "extension update check failed")),
        CHECK_INTERVAL_MS,
    );
    timer.unref();
    return {
        stop: () => {
            clearTimeout(initial);
            clearInterval(timer);
        },
    };
};
