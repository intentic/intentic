import type { EngineChannel, EngineId, EngineRow, EnginesView } from "@intentic/sandbox-contract/schemas/engines";
import { ENGINE_IDS } from "@intentic/sandbox-contract/schemas/engines";
import { errorMessage } from "@intentic/base/errors";
import type { RuntimeDomain } from "@intentic/sandbox-contract/state/runtime-state";
import { isNewer } from "@intentic/sandbox-contract/state/versions";
import type { Logger } from "pino";
import { opt } from "../opt.js";
import type { BootRole } from "../agent/providers/provider-module.js";
import { refreshClaudeSdk } from "./claude-sdk.js";
import { onRuntimeChange, publishRuntimeChange } from "../seams/runtime-feed.js";
import { blessedEntry, blessedListReadAt, blessedListSource, lowestSatisfying, shownList, targetVersion } from "./engine-channel.js";
import { ENGINE_DESCRIPTORS, engineDescriptor } from "./engine-descriptors.js";
import { type EngineInstallOutcome, installEngine, isEngineInstalling } from "./engine-install.js";
import { engineChannel, readEngineChannels, setEngineChannel, DEFAULT_CHANNEL } from "./engine-policy.js";
import { carryEngineOver, engineServing, forgetEngineResolution, resolveEngine } from "./engine-resolve.js";
import {
    activateVersion,
    deactivate,
    engineDiskBytes,
    engineVersionDir,
    installedVersions,
    quarantineVersion,
    readEngineState,
} from "./engine-store.js";

// The verbs the card and daily check share:
// - view: what each engine runs, its channel's target, and the way back.
// - converge: installs what the channel asks for when that isn't already running; the daily check is this, over every
//   engine something here can use (WantedEngines).
// - update: converges one engine now, or installs an owner-named version to get past a floor the blessed list has not
//   caught up with.
// - update all: update, over every engine with one on offer, in turn, as the daemon's own work.
// - revert: goes back to the version kept behind the current one, or the image's copy.
// - channel: writes the standing answer, acting on it at once only for `image`.
// A version outside the channel only ever arrives through the explicit update-anyway path; converge auto-installs
// everything else.

export interface EngineHost {
    readonly workspace: { readonly root: string };
    readonly logger: Logger;
}

// Installer is a parameter on every verb, defaulting to the store's; the seam lets a suite drive the decisions here
// without a real download, and without confusing "decided not to" with "installed quickly".
export type EngineInstaller = (id: EngineId, version: string) => Promise<EngineInstallOutcome>;

const updating = new Set<EngineId>();
// Waiting their turn in an "Update all" (updateAllEngines): drawn installing from the start, so every window shows the
// whole batch, not only the engine under way.
const queued = new Set<EngineId>();

const rowOf = async (root: string, id: EngineId): Promise<EngineRow> => {
    const descriptor = engineDescriptor(id);
    const [baked, state, resolved, channel, blessed, disk] = await Promise.all([
        descriptor.baked(),
        readEngineState(id),
        resolveEngine(id),
        engineChannel(root, id),
        shownList().then((read) => read?.entries[id]?.blessed),
        engineDiskBytes(id),
    ]);
    // A live process's copy wins over the pointer: until it restarts, that is what a turn started now reaches.
    const live = engineServing(id) ?? resolved;
    const running = live.source === "store" ? live.version : baked;
    const target = await targetVersion(id, channel, state, "shown");
    return {
        id,
        label: descriptor.label,
        running: { ...opt("version", running), source: live.source },
        ...opt("baked", baked),
        channel,
        // An offer exists only when it differs from what's running; a matching channel is steady state, not pending.
        ...opt(
            "offered",
            target === undefined || target === running ? undefined : { version: target, blessed: blessed !== undefined && blessed === target },
        ),
        ...opt("blessed", blessed),
        ...opt("previous", state.previous),
        ...opt("installing", updating.has(id) || queued.has(id) || isEngineInstalling(id) ? true : undefined),
        quarantined: [...state.quarantined],
        diskBytes: disk,
    };
};

export const enginesView = async (host: EngineHost): Promise<EnginesView> => {
    // One list read for the whole view; five independent row reads would be five conditional requests.
    await shownList();
    const engines = await Promise.all(ENGINE_IDS.map((id) => rowOf(host.workspace.root, id)));
    return {
        engines,
        listSource: blessedListSource(),
        ...opt("listReadAt", blessedListReadAt()),
        ...opt("checkedAt", lastCheckedAt),
    };
};

// When the daily check last ran, in-process; a restart has nothing to report until it runs again.
let lastCheckedAt: string | undefined;

export interface EngineApplied {
    readonly ok: true;
    readonly version: string;
    readonly source: "image" | "store";
    readonly fromNextTurn: boolean;
}

// Installs what the channel asks for when that isn't already running; returns undefined for nothing to do, the daily
// check's usual answer.
const convergeEngine = async (host: EngineHost, id: EngineId, install: EngineInstaller): Promise<EngineApplied | undefined> => {
    const channel = await engineChannel(host.workspace.root, id);
    if (channel.kind === "image") {
        // Not a no-op: switching to image while the store is active must land on the baked copy by the next turn.
        const state = await readEngineState(id);
        if (state.active === undefined) {
            return undefined;
        }
        await deactivate(id);
        forgetEngineResolution(id);
        return { ok: true, version: (await engineDescriptor(id).baked()) ?? "image", source: "image", fromNextTurn: true };
    }
    const state = await readEngineState(id);
    const target = await targetVersion(id, channel, state);
    // Compared against what's running, not just `active`; a fresh box's baked version already satisfies blessed.
    const running = state.active ?? (await engineDescriptor(id).baked());
    if (target === undefined || target === running) {
        return undefined;
    }
    return apply(host, id, target, install);
};

// Installs one version and makes it current: no target means whatever the channel asks for, a version is a deliberate
// unblessed pick, and a floor (the turn-failed path) is resolved here to the lowest one that clears it.
export const updateEngine = async (
    host: EngineHost,
    id: EngineId,
    target?: { version?: string; floor?: string },
    install: EngineInstaller = installEngine,
): Promise<EngineApplied | undefined> => {
    updating.add(id);
    publishRuntimeChange("engines");
    try {
        const applied = await installTarget(host, id, target, install);
        // A version already selected but not yet serving (the translator's proxy still on the copy it was spawned on)
        // is what the card offered: the press carries the process over, rather than answering that nothing was to do.
        return (await carryOver(host, id)) ? (applied ?? (await selectedNow(id))) : applied;
    } finally {
        updating.delete(id);
        publishRuntimeChange("engines");
    }
};

const installTarget = async (
    host: EngineHost,
    id: EngineId,
    target: { version?: string; floor?: string } | undefined,
    install: EngineInstaller,
): Promise<EngineApplied | undefined> => {
    if (target?.version !== undefined) {
        return apply(host, id, target.version, install);
    }
    if (target?.floor !== undefined) {
        const version = await versionForFloor(id, target.floor);
        if (version === undefined) {
            // Nothing published satisfies it, or the registry was unreachable; refuse rather than guess a version.
            throw new Error(`no published ${id} version is at or above ${target.floor}`);
        }
        const applied = await apply(host, id, version, install);
        await assertFloorCleared(host, id, version, target.floor);
        return applied;
    }
    return convergeEngine(host, id, install);
};

// The owner's change reaches a long-lived process now, not when the daemon next has no turn running (engine-resolve.ts).
// The pointer already moved, so a process that will not move is logged, not thrown: the next turn reaches the new copy.
const carryOver = async (host: EngineHost, id: EngineId): Promise<boolean> =>
    carryEngineOver(id).catch((error: unknown) => {
        host.logger.warn({ err: error, engine: id }, "engine: the running process could not be moved onto the selected copy");
        return false;
    });

// What a carried-over process now runs, for an Update whose version the store had already selected.
const selectedNow = async (id: EngineId): Promise<EngineApplied> => {
    const resolved = await resolveEngine(id);
    const version = resolved.source === "store" ? resolved.version : await engineDescriptor(id).baked();
    return { ok: true, version: version ?? "image", source: resolved.source, fromNextTurn: true };
};

export interface EnginesUpdated {
    readonly updated: EngineId[];
    readonly failed: { readonly id: EngineId; readonly error: string }[];
}

const updateOffered = async (host: EngineHost, install: EngineInstaller): Promise<EnginesUpdated> => {
    const view = await enginesView(host);
    const targets = view.engines.filter((row) => row.offered !== undefined && !updating.has(row.id)).map((row) => row.id);
    for (const id of targets) {
        queued.add(id);
    }
    publishRuntimeChange("engines");
    const outcome: EnginesUpdated = { updated: [], failed: [] };
    for (const id of targets) {
        try {
            if ((await updateEngine(host, id, undefined, install)) !== undefined) {
                outcome.updated.push(id);
            }
        } catch (error) {
            outcome.failed.push({ id, error: errorMessage(error) });
        } finally {
            queued.delete(id);
        }
    }
    return outcome;
};

// The batch going now: a second "Update all" (another window, a page reloaded mid-batch) is answered with its end.
let batch: Promise<EnginesUpdated> | undefined;

// "Update all": every engine with an update on offer, in turn, as the daemon's own work. One engine's failure does not
// stop the rest. The page that asked may close at any point; the batch still runs to its end.
export const updateAllEngines = (host: EngineHost, install: EngineInstaller = installEngine): Promise<EnginesUpdated> => {
    // Cleared however it ends: a batch that could not even read what is on offer must not answer every later press.
    batch ??= updateOffered(host, install).finally(() => {
        batch = undefined;
        publishRuntimeChange("engines");
    });
    return batch;
};

// Confirms the floor was actually cleared, since picking the version rested on an assumption about the provider's
// numbering. A copy that falls short is quarantined and rolled back instead of left claiming success.
const assertFloorCleared = async (host: EngineHost, id: EngineId, version: string, floor: string): Promise<void> => {
    const descriptor = engineDescriptor(id);
    if (descriptor.reportedVersion === undefined) {
        return;
    }
    const prefix = engineVersionDir(id, version);
    const reported = await descriptor.reportedVersion(prefix);
    if (reported !== undefined && (reported === floor || isNewer(reported, floor))) {
        return;
    }
    const reason = `${version} reports itself as ${reported ?? "an unknown version"}, which does not meet the ${floor} the provider requires`;
    await quarantineVersion(id, version, reason, new Date().toISOString());
    forgetEngineResolution(id);
    host.logger.warn({ engine: id, version, floor, reported }, "engine install did not clear the floor");
    throw new Error(reason);
};

const apply = async (host: EngineHost, id: EngineId, version: string, install: EngineInstaller): Promise<EngineApplied> => {
    const outcome = await install(id, version);
    if (!outcome.ok) {
        host.logger.warn({ engine: id, version, reason: outcome.reason }, "engine install refused");
        throw new Error(outcome.reason);
    }
    host.logger.info({ engine: id, version, reused: outcome.reused }, "engine version active");
    return { ok: true, version, source: "store", fromNextTurn: true };
};

// Back to the version kept behind this one, or the image's copy when there is none; both are pointer moves, safe when
// the network is the problem.
export const revertEngine = async (host: EngineHost, id: EngineId): Promise<EngineApplied> => {
    try {
        const applied = await revertOnce(host, id);
        // A revert is often a way off a broken version: the copy it left must not go on serving until the daemon is idle.
        await carryOver(host, id);
        return applied;
    } finally {
        publishRuntimeChange("engines");
    }
};

// A version the owner went back from is set aside for automatic selection, so the next daily check or boot does not
// install it again while it is still what the channel blesses: the revert sticks until a newer version is blessed, and
// choosing it again by hand ("Update to") takes it out of the list, as it does for any quarantined version.
const REVERTED = "the owner went back from it; it is not installed again until a newer version is blessed or it is chosen by hand";

const setAsideReverted = async (id: EngineId, left: string | undefined): Promise<void> => {
    if (left !== undefined) {
        await quarantineVersion(id, left, REVERTED, new Date().toISOString());
    }
};

const revertOnce = async (host: EngineHost, id: EngineId): Promise<EngineApplied> => {
    const state = await readEngineState(id);
    const previous = state.previous;
    if (previous !== undefined && (await installedVersions(id)).includes(previous)) {
        await activateVersion(id, previous);
        await setAsideReverted(id, state.active === previous ? undefined : state.active);
        forgetEngineResolution(id);
        host.logger.info({ engine: id, version: previous, ...opt("setAside", state.active) }, "engine reverted");
        return { ok: true, version: previous, source: "store", fromNextTurn: true };
    }
    await deactivate(id);
    await setAsideReverted(id, state.active);
    forgetEngineResolution(id);
    const baked = await engineDescriptor(id).baked();
    host.logger.info({ engine: id, ...opt("version", baked) }, "engine reverted to the image's copy");
    // `image` stands in when a baked version can't be named (a PATH binary); the row still needs an answer.
    return { ok: true, version: baked ?? "image", source: "image", fromNextTurn: true };
};

// Writes the standing answer and converges immediately only when no download is needed: switching to `image` takes
// effect at once, the other three wait for Update or the daily check.
export const setChannel = async (host: EngineHost, id: EngineId, channel: EngineChannel): Promise<EngineChannel> => {
    const stored = await setEngineChannel(host.workspace.root, id, channel);
    try {
        if (stored.kind === "image") {
            await convergeEngine(host, id, installEngine);
            await carryOver(host, id);
        }
    } finally {
        publishRuntimeChange("engines");
    }
    return stored;
};

// The lowest published version that clears a floor the sandbox was just refused by; offered as a click, never taken
// automatically, since unblessed versions need a person's consent.
const versionForFloor = async (id: EngineId, floor: string): Promise<string | undefined> => {
    const entry = await blessedEntry(id);
    // If the list has already caught up, the blessed version is the answer; no unblessed step needed.
    if (entry !== undefined && (entry.blessed === floor || isNewer(entry.blessed, floor))) {
        return entry.blessed;
    }
    return lowestSatisfying(id, floor);
};

const CHECK_INTERVAL_MS = 24 * 60 * 60_000;
// Delayed past boot so an engine check does not race the boot path's own network work and slow it.
const INITIAL_DELAY_MS = 90_000;

// The engines something connected here can run, which are the only ones the check keeps current. It kept all nine until
// 2026-12-26: a new sandbox with no account connected fetched 2.3 GB of them 90 seconds after boot, and one test sandbox
// doing so was a third of everything written to the owner's disk in those minutes. The rest arrive when they are
// connected: a vendor's own at Connect (engine-install.ts ensureEngineBinary), the image's at the check that follows.
export type WantedEngines = () => Promise<ReadonlySet<EngineId>>;

// Converges every wanted engine and each one the owner set a channel for; answers how many of them were wanted.
export const checkEngines = async (host: EngineHost, wanted: WantedEngines, install: EngineInstaller = installEngine): Promise<number> => {
    const [channels, inUse] = await Promise.all([readEngineChannels(host.workspace.root), wanted()]);
    for (const descriptor of ENGINE_DESCRIPTORS) {
        const chosen = channels[descriptor.id];
        if ((chosen ?? DEFAULT_CHANNEL).kind === "image" || (chosen === undefined && !inUse.has(descriptor.id))) {
            continue;
        }
        try {
            const applied = await convergeEngine(host, descriptor.id, install);
            if (applied !== undefined) {
                host.logger.info({ engine: descriptor.id, version: applied.version }, "engine updated by the daily check");
            }
        } catch (error) {
            // One engine's failure does not stop the sweep; the rest still get checked.
            host.logger.warn({ err: error, engine: descriptor.id }, "engine check failed");
        }
    }
    lastCheckedAt = new Date().toISOString();
    return inUse.size;
};

// What a first connection is announced on: an account's file written (account-files.ts), a card added.
const CONNECTED_ON: readonly RuntimeDomain[] = ["needs-you", "capabilities"];

// One pass shortly after boot, then daily, unref'd and best-effort; while nothing here wants an engine, also when
// something may have been connected, so the first account's engines are brought current then and not a day later. The
// check runs only on the container's owning daemon, avoiding a two-daemon download race; the boot log runs on both,
// since each process answers for its own version.
export const startEngineWatch = (host: EngineHost, role: BootRole, wanted: WantedEngines): { stop: () => void } => {
    void refreshClaudeSdk()
        .then((status) => host.logger.info({ ...status }, "claude engine"))
        .catch((error: unknown) => host.logger.warn({ err: error }, "claude engine: could not resolve at boot"));
    if (!role.container) {
        return { stop: () => undefined };
    }
    let checking = false;
    // Whether the last check found nothing to keep current.
    let idle = false;
    const check = (): void => {
        if (checking) {
            return;
        }
        checking = true;
        checkEngines(host, wanted)
            .then((count) => {
                idle = count === 0;
            })
            .catch((error: unknown) => host.logger.warn({ err: error }, "engine check could not run"))
            .finally(() => {
                checking = false;
            });
    };
    const initial = setTimeout(check, INITIAL_DELAY_MS);
    initial.unref();
    // allow(product-polling): a daily update check against the engines' registry, which pushes nothing; a wall-clock schedule.
    const timer = setInterval(check, CHECK_INTERVAL_MS);
    timer.unref();
    const unsubscribe = onRuntimeChange((domains) => (idle && domains.some((domain) => CONNECTED_ON.includes(domain)) ? check() : undefined));
    return {
        stop: () => {
            unsubscribe();
            clearTimeout(initial);
            clearInterval(timer);
        },
    };
};
