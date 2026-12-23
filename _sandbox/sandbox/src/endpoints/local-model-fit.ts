import { readFile, stat } from "node:fs/promises";
import { LOCAL_DECISION_MODELS, LOCAL_DECISION_WINDOW, type LocalWeights } from "@intentic/sandbox-contract/models/endpoints/local-decision-models";
import { LOCAL_MODEL_KV_BYTES_PER_TOKEN, LOCAL_MODEL_WINDOW_DEFAULT, LOCAL_MODEL_WINDOWS, LOCAL_MODELS, type LocalModelChoice } from "@intentic/sandbox-contract/schemas/capabilities";
import type { LocalModelFitResponse, LocalModelPrefetch } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { forkedExec } from "@intentic/base/git";
import { opt } from "../opt.js";
import { decisionMsOf } from "./decisions/decision-speed.js";
import { localModelWeightsPath } from "./local-model.js";
import { llamaServerProcesses } from "./local-model-load.js";

// What this machine can actually run, measured rather than assumed, as two figures that answer two questions:
// - full speed: does the whole model fit in the sandbox's FREE memory? This sizes the connect view's offers.
// - fits at all: does it fit in the sandbox's memory by total? This alone gates a start (localmodel.handler's
//   admission check), since a start frees what the model it replaces holds.
// The sandbox serves on the CPU only: a GPU model is a server on the host, reached as a model endpoint.
// Both come from here, so a view cannot offer a model the daemon will then refuse (full speed implies fits at all), nor
// quote a figure the refusal was not decided on.

// Deliberately conservative; the real per-device authority is llama.cpp's own fitter. The runtime floor is what the
// server costs before a single token: weights mapped, context buffers, the graph. Binary, like every other figure this
// feature quotes, since all of them are compared against a machine's RAM.
const MODEL_RUNTIME_BYTES = 1024 ** 3;
// A model may have most of the box, never all of it: the daemon, the harness and whatever the agent runs live here too.
const MODEL_CAPACITY_SHARE = 0.8;

export const estimatedModelMemory = (weightsBytes: number, window: number): number =>
    weightsBytes + window * LOCAL_MODEL_KV_BYTES_PER_TOKEN + MODEL_RUNTIME_BYTES;

// The container's own ceiling where it binds, the engine's total otherwise: a 64 GB host says nothing about a sandbox
// capped at 8, and a cap past the engine's total never binds.
export const memoryFrom = (cgroupMax: string, meminfo: string): { bytes: number; capped: boolean } => {
    const engine = Number(/^MemTotal:\s+(\d+) kB$/m.exec(meminfo)?.[1] ?? 0) * 1024;
    const cap = /^\d+$/.test(cgroupMax.trim()) ? Number(cgroupMax.trim()) : undefined;
    return cap !== undefined && (engine <= 0 || cap < engine) ? { bytes: cap, capped: true } : { bytes: engine, capped: false };
};

// What is free right now: the kernel's MemAvailable, and inside a cap the cap's own headroom, whichever is smaller. A
// cgroup's usage counts page cache the kernel drops before it refuses an allocation, so its inactive half is not use.
// Undefined where neither can be read, which is "unmeasured", never "none free".
export const freeMemoryFrom = (readings: {
    readonly cgroupMax: string;
    readonly cgroupCurrent: string;
    readonly cgroupStat: string;
    readonly meminfo: string;
}): number | undefined => {
    const kb = /^MemAvailable:\s+(\d+) kB$/m.exec(readings.meminfo)?.[1];
    const available = kb === undefined ? undefined : Number(kb) * 1024;
    const digits = (text: string): number | undefined => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : undefined);
    const cap = digits(readings.cgroupMax);
    const current = digits(readings.cgroupCurrent);
    const inactive = Number(/^inactive_file (\d+)$/m.exec(readings.cgroupStat)?.[1] ?? 0);
    const headroom = cap === undefined || current === undefined ? undefined : Math.max(0, cap - Math.max(0, current - inactive));
    const readable = [available, headroom].filter((bytes) => bytes !== undefined);
    return readable.length === 0 ? undefined : Math.min(...readable);
};

export const hostMemory = async (): Promise<{ bytes: number; capped: boolean; freeBytes: number | undefined }> => {
    const [cgroupMax, cgroupCurrent, cgroupStat, meminfo] = await Promise.all([
        readFile("/sys/fs/cgroup/memory.max", "utf8").catch(() => "max"),
        // allow(silent-catch): Absent or unreadable kernel counters contribute no cgroup reading; meminfo is the fallback.
        readFile("/sys/fs/cgroup/memory.current", "utf8").catch(() => ""),
        // allow(silent-catch): Absent or unreadable kernel counters contribute no cgroup reading; meminfo is the fallback.
        readFile("/sys/fs/cgroup/memory.stat", "utf8").catch(() => ""),
        // allow(silent-catch): Unavailable procfs leaves free memory unknown rather than inventing a reading.
        readFile("/proc/meminfo", "utf8").catch(() => ""),
    ]);
    return { ...memoryFrom(cgroupMax, meminfo), freeBytes: freeMemoryFrom({ cgroupMax, cgroupCurrent, cgroupStat, meminfo }) };
};

const fileOf = (choice: Pick<LocalWeights, "id">): string => choice.id.split("/").at(-1) ?? "";
const DECISION_FILES: ReadonlySet<string> = new Set(LOCAL_DECISION_MODELS.map(fileOf));

// What this sandbox's own llama-servers hold, by the slot each serves in: a start stops the other models of its own slot
// and restarts its own (localmodel.handler), so what that slot holds is free to the model being sized, and what the other
// one holds is not. Without it the model already serving would read as not fitting on the machine it is running on.
export interface HeldBySlot {
    readonly chat: number;
    readonly decisions: number;
}
export const heldByLocalModels = async (): Promise<HeldBySlot> => {
    const held = { chat: 0, decisions: 0 };
    for (const server of await llamaServerProcesses()) {
        held[DECISION_FILES.has(server.weights) ? "decisions" : "chat"] += server.residentBytes;
    }
    return held;
};

// A bare dev run has no llama-server; the local lane then costs a rebuild before it can serve anything.
export const llamaServerMissing = async (): Promise<boolean> =>
    forkedExec("llama-server", ["--version"]).then(
        () => false,
        (error) => (error as NodeJS.ErrnoException).code === "ENOENT",
    );

export interface LocalModelBudget {
    readonly memoryBytes: number;
    readonly memoryCapped: boolean;
    // Fits at all: what a start is admitted against, by total rather than free, since a start frees what the model it
    // replaces holds. Zero means "unmeasurable", which every caller reads as "admit
    // anything" rather than "admit nothing" — refusing on a reading we could not take would be worse than letting
    // llama.cpp decide.
    readonly budgetBytes: number;
    // The host's free memory, read beside the totals; undefined when unmeasurable.
    readonly hostFreeBytes: number | undefined;
}

export const localModelBudget = async (): Promise<LocalModelBudget> => {
    const host = await hostMemory();
    return {
        memoryBytes: host.bytes,
        memoryCapped: host.capped,
        budgetBytes: Math.round(host.bytes * MODEL_CAPACITY_SHARE),
        hostFreeBytes: host.freeBytes,
    };
};

// An unmeasurable budget admits everything: see LocalModelBudget.budgetBytes.
export const fitsBudget = (budgetBytes: number, weightsBytes: number, window: number): boolean =>
    budgetBytes <= 0 || estimatedModelMemory(weightsBytes, window) <= budgetBytes;

export interface FullSpeedBudget {
    readonly bytes: number;
}

// What a model may take and still run at full speed: the same share of the free memory the box keeps for everything
// else, plus what this sandbox's own servers hold. Undefined when free memory could not be read: an offer sized
// against nothing would be a guess.
export const fullSpeedFrom = (reading: { readonly hostFreeBytes: number | undefined; readonly heldBytes: number }): FullSpeedBudget | undefined =>
    reading.hostFreeBytes === undefined ? undefined : { bytes: Math.round((reading.hostFreeBytes + reading.heldBytes) * MODEL_CAPACITY_SHARE) };

// Measured, never assumed: zero free is a real answer that runs nothing at full speed.
export const runsAtFullSpeed = (fullSpeed: FullSpeedBudget, weightsBytes: number, window: number): boolean =>
    estimatedModelMemory(weightsBytes, window) <= fullSpeed.bytes;

const held = async (root: string, choice: LocalWeights): Promise<boolean> =>
    stat(localModelWeightsPath(root, { file: fileOf(choice) })).then(
        () => true,
        () => false,
    );

const WINDOWS = LOCAL_MODEL_WINDOWS.map(Number);
const DEFAULT_WINDOW = Number(LOCAL_MODEL_WINDOW_DEFAULT);

// Whether a rung is one to offer.
type Sizing = (weightsBytes: number, window: number) => boolean;

// The largest rung this model fits in, capped at the default: a bigger window than one full turn needs buys nothing a
// first-time reader asked for, and costs a gigabyte a rung. Undefined when even the smallest will not fit.
const windowFor = (sized: Sizing, choice: LocalModelChoice): number | undefined =>
    [...WINDOWS]
        .filter((tokens) => tokens <= DEFAULT_WINDOW)
        .sort((left, right) => right - left)
        .find((tokens) => sized(choice.weightsBytes, tokens));

const offer = (sized: Sizing, choice: LocalModelChoice | undefined): { model: string; context: string } | undefined => {
    if (choice === undefined) {
        return undefined;
    }
    const window = windowFor(sized, choice);
    return window === undefined ? undefined : { model: choice.id, context: String(window) };
};

// Heaviest weights that still run at full speed: the list is smallest-first, so the last survivor is the best this
// machine runs.
const bestChoice = (sized: Sizing): LocalModelChoice | undefined =>
    LOCAL_MODELS.findLast((choice) => choice.tier === "work" && windowFor(sized, choice) !== undefined);

const instantChoice = (): LocalModelChoice | undefined => LOCAL_MODELS.find((choice) => choice.tier === "instant");

export interface LocalModelOffers {
    readonly instant?: { readonly model: string; readonly context: string };
    readonly best?: { readonly model: string; readonly context: string };
}

// The connect view's two offers from the two readings. An offer runs at full speed and also fits at all: the first
// nearly always implies the second and is not trusted to, since an offer the admission check would refuse is the one
// failure this module exists to make impossible. Where free memory could not be read (fullSpeed undefined) the offers
// fall back to fitting at all, which is what they were sized on before.
export const localModelOffers = (budgetBytes: number, fullSpeed: FullSpeedBudget | undefined): LocalModelOffers => {
    const sized: Sizing = (weightsBytes, window) =>
        fitsBudget(budgetBytes, weightsBytes, window) && (fullSpeed === undefined || runsAtFullSpeed(fullSpeed, weightsBytes, window));
    return { ...opt("instant", offer(sized, instantChoice())), ...opt("best", offer(sized, bestChoice(sized))) };
};

export const localModelFit = async (root: string, prefetch: LocalModelPrefetch): Promise<LocalModelFitResponse> => {
    const [budget, ownServers, serverMissing] = await Promise.all([localModelBudget(), heldByLocalModels(), llamaServerMissing()]);
    const fullSpeed = fullSpeedFrom({ hostFreeBytes: budget.hostFreeBytes, heldBytes: ownServers.chat });
    const beside = fullSpeedFrom({ hostFreeBytes: budget.hostFreeBytes, heldBytes: ownServers.decisions });
    const { instant, best } = localModelOffers(budget.budgetBytes, fullSpeed);
    const options = await Promise.all(
        LOCAL_MODELS.map(async (choice) => ({
            model: choice.id,
            label: choice.label,
            tier: choice.tier,
            weightsBytes: choice.weightsBytes,
            held: await held(root, choice),
            windows: WINDOWS.map((tokens) => ({
                tokens,
                totalBytes: Math.round(estimatedModelMemory(choice.weightsBytes, tokens)),
                fits: fitsBudget(budget.budgetBytes, choice.weightsBytes, tokens),
                ...opt("fullSpeed", fullSpeed === undefined ? undefined : runsAtFullSpeed(fullSpeed, choice.weightsBytes, tokens)),
            })),
        })),
    );
    return {
        memoryBytes: budget.memoryBytes,
        memoryCapped: budget.memoryCapped,
        budgetBytes: budget.budgetBytes,
        ...opt("fullSpeedBytes", fullSpeed?.bytes),
        serverReady: !serverMissing,
        options,
        ...(instant === undefined ? {} : { instant }),
        ...(best === undefined ? {} : { best }),
        decisions: await Promise.all(
            LOCAL_DECISION_MODELS.map(async (choice) => ({
                model: choice.id,
                label: choice.label,
                weightsBytes: choice.weightsBytes,
                held: await held(root, choice),
                totalBytes: Math.round(estimatedModelMemory(choice.weightsBytes, LOCAL_DECISION_WINDOW)),
                fits: fitsBudget(budget.budgetBytes, choice.weightsBytes, LOCAL_DECISION_WINDOW),
                ...opt("fullSpeed", beside === undefined ? undefined : runsAtFullSpeed(beside, choice.weightsBytes, LOCAL_DECISION_WINDOW)),
                licence: choice.licence,
                ...opt("decisionMs", decisionMsOf(fileOf(choice))),
            })),
        ),
        prefetch,
    };
};
