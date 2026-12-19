import { access } from "node:fs/promises";
import { constants } from "node:fs";
import type { EngineId } from "@intentic/sandbox-contract/schemas/engines";
import { resolveOnPath } from "../image/on-path.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { engineDescriptor, type EnginePaths } from "./engine-descriptors.js";
import { engineVersionDir, isQuarantined, readEngineState } from "./engine-store.js";

// Which copy of an engine a turn gets: the store's, or the image's when the store is missing, unreadable, or
// quarantined — silently, since this sits in the turn path. `image` carries no paths; the consumer's existing
// resolution already is the image answer. Cached a few seconds, not the process's life, so Update reaches the next
// turn, not the next restart.

export interface ResolvedEngine {
    readonly id: EngineId;
    // Absent when the image answer's version cannot be named cheaply (a PATH binary); present for a store answer.
    readonly version?: string;
    readonly source: "image" | "store";
    // The installed prefix, for the store answer only.
    readonly prefix?: string;
    // Empty for the image answer; the consumer's own existing resolution stands in for it.
    readonly paths: EnginePaths;
}

const TTL_MS = 5_000;

interface Cached {
    readonly at: number;
    readonly resolved: Promise<ResolvedEngine>;
}

const cache = new Map<EngineId, Cached>();

const imageAnswer = (id: EngineId): ResolvedEngine => ({ id, source: "image", paths: {} });

const resolveNow = async (id: EngineId): Promise<ResolvedEngine> => {
    const state = await readEngineState(id);
    const version = state.active;
    // A copy an older daemon installed can be one this build no longer drives; the image's own copy serves instead.
    if (version === undefined || isQuarantined(state, version) || engineDescriptor(id).incompatible?.(version) !== undefined) {
        return imageAnswer(id);
    }
    const prefix = engineVersionDir(id, version);
    // Directory can vanish without the pointer knowing (GC elsewhere, restored snapshot); checked, not trusted.
    if (
        !(await access(prefix, constants.F_OK).then(
            () => true,
            () => false,
        ))
    ) {
        return imageAnswer(id);
    }
    const paths = await engineDescriptor(id).paths(prefix);
    return { id, version, source: "store", prefix, paths };
};

export const resolveEngine = (id: EngineId, now: number = Date.now()): Promise<ResolvedEngine> => {
    const cached = cache.get(id);
    if (cached !== undefined && now - cached.at < TTL_MS) {
        return cached.resolved;
    }
    // Never rejects; a rejected cached promise would poison every later read until the TTL passed.
    const resolved = resolveNow(id).catch(() => imageAnswer(id));
    cache.set(id, { at: now, resolved });
    return resolved;
};

// The store's binary, the image's copy on PATH, or nothing; a core image with no provider packs is a known, explainable
// absence rather than a bare name that ENOENTs on spawn.
export const engineBinary = async (id: EngineId): Promise<string | undefined> => {
    const command = engineDescriptor(id).command;
    return (await resolveEngine(id)).paths.binPath ?? (command === undefined ? undefined : resolveOnPath(command));
};

// Whether a spawned engine has a copy here to run: an Environment-card install counts as much as the image's own.
export const engineReady = async (id: EngineId): Promise<boolean> => (await engineBinary(id)) !== undefined;

// What a long-lived engine process is serving right now, where that can lag the pointer: the translator resolves its
// binary once per spawn and keeps it until it restarts. Read by the Environment card, so it names the copy a turn
// started now would really reach rather than the one the store has selected. Undefined while no such process is up.
const serving = new Map<EngineId, ResolvedEngine>();

export const noteEngineServing = (id: EngineId, resolved: ResolvedEngine | undefined): void => {
    const before = serving.get(id);
    if (resolved === undefined) {
        serving.delete(id);
    } else {
        serving.set(id, resolved);
    }
    // The card draws this copy and holds no clock: a process that moves on its own, an idle swap or a respawn after a
    // crash, says so, or every open card keeps naming the copy it left.
    if (before?.version !== resolved?.version || before?.source !== resolved?.source) {
        publishRuntimeChange("engines");
    }
};

export const engineServing = (id: EngineId): ResolvedEngine | undefined => serving.get(id);

// How such a process is moved onto the selected copy at once, registered by whoever runs it (the translator's
// supervisor). Left to itself it moves only while no turn runs anywhere on the daemon, which a sandbox with agents always
// at work may not reach for hours: the card then offered an Update the store had already done, and the press did
// nothing. The owner's Update or revert asks for the copy now, so it goes now (engines.ts).
type CarryOver = () => Promise<boolean>;
const carriers = new Map<EngineId, CarryOver>();

export const onEngineCarryOver = (id: EngineId, carry: CarryOver): (() => void) => {
    carriers.set(id, carry);
    return () => {
        if (carriers.get(id) === carry) {
            carriers.delete(id);
        }
    };
};

// Answers whether a running process was moved; false where none runs, or it already runs the selected copy.
export const carryEngineOver = async (id: EngineId): Promise<boolean> => (await carriers.get(id)?.()) ?? false;

// Drops the cache immediately: this process just moved the pointer itself, or a test suite is switching fixture trees.
export const forgetEngineResolution = (id?: EngineId): void => {
    if (id === undefined) {
        cache.clear();
        return;
    }
    cache.delete(id);
};
