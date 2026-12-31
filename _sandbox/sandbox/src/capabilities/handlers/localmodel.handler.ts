import { readFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { type Capability, LOCAL_MODEL_CODES, type LocalModelConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { packFragment } from "../../image/packs.js";
import { opt } from "../../opt.js";
import { decisionMsOf, measureDecisions } from "../../endpoints/decisions/decision-speed.js";
import { estimatedModelMemory, fitsBudget, heldByLocalModels, llamaServerMissing, localModelBudget } from "../../endpoints/local-model-fit.js";
import { llamaServerProcesses } from "../../endpoints/local-model-load.js";
import {
    abortWeights,
    ensureWeights,
    fileSize,
    verifyWeights,
    weightsGb as gb,
    weightsProgress,
    weightsReady,
    weightsTrusted,
} from "../../endpoints/local-model-weights.js";
import {
    fitsAgentTurn,
    isDecisionEntry,
    localModelEndpointConfig,
    localModelLabel,
    localModelPort,
    localModelSource,
    localModelWeightsPath,
    localModelWindow,
    localModelWindowLabel,
    type LocalModelSource,
} from "../../endpoints/local-model.js";
import { advanceIdle, type IdleSample } from "../../endpoints/local-model-idle.js";
import { parseProcStat } from "@intentic/base/proc-stat";
import type { CapabilityCtx, CapabilityHandler } from "../capability.js";
import { localModelPanelKey } from "../../ports/panel-keys.js";

// A model the sandbox runs itself: the user picks weights, this downloads and serves them with the bundled
// llama-server; the entry then IS an endpoint. Apply returns before the download finishes; a background job re-syncs
// the translator once the server actually serves. It runs on the CPU: a GPU model is a server on the host (Ollama,
// LM Studio, llama.cpp), reached as a model endpoint, never a CUDA build inside this image.

const weightsPath = (ctx: CapabilityCtx, source: LocalModelSource): string => localModelWeightsPath(ctx.workspace.root, source);

// Two models serve at once at most, one of each: the chat model, and a decision model beside it, which is a fraction of
// its size, answers other questions, and would be no use if every chat pushed it out. Within a slot the newest wins.
type Slot = "chat" | "decisions";
// What a server is started as: its slot, and the window it is given.
interface Serving {
    readonly slot: Slot;
    readonly window: number;
}
const servingOf = (config: LocalModelConfig): Serving => ({ slot: isDecisionEntry(config) ? "decisions" : "chat", window: localModelWindow(config) });

// This handler's own ledgers, keyed by ENTRY, unlike the weights cache's, which are keyed by destination path: one
// download can be what several entries are waiting on, while a job, a failure and a serving slot belong to an entry.
const jobs = new Map<string, { readonly what: string; readonly abort: AbortController }>();
const failures = new Map<string, { readonly message: string; readonly code?: string }>();
// Unloaded by idle-unload and not started since: the next turn that asks brings it back, so it is asleep, not broken.
const asleep = new Set<string>();
const selected = new Map<Slot, string>();
let serverSwitch = Promise.resolve();

// serverCommand's flags, each pinned against a bug:
//   --ctx-size the entry's chosen window, never native (dwarfs the weights) or a flat number (may not fit a turn)
//   --parallel 1 llama.cpp defaults to 4 slots, each reserving the full window again
//   --cache-type q8_0 halves the reservation at negligible quality cost
//   --jinja curated models carry their own chat/tool template in the GGUF
// And for a decision model, which reads a whole question as one batch and refuses one that does not fit it:
//   --batch-size, --ubatch-size the window itself, so what the window holds is what it can be asked
//   --threads a few: on a busy host eight of them waited on each other and a one-second answer took ten (2026-12-22)
const DECISION_THREADS = 4;
export const serverCommand = (path: string, port: number, { slot, window }: Serving, cpus = availableParallelism()): string =>
    [
        `llama-server -m '${path}' --host 127.0.0.1 --port ${port} --ctx-size ${window} --parallel 1 --cache-type-k q8_0 --cache-type-v q8_0 --jinja`,
        ...(slot === "decisions" ? [`--batch-size ${window} --ubatch-size ${window} --threads ${Math.min(DECISION_THREADS, Math.max(1, Math.floor(cpus / 2)))}`] : []),
    ].join(" ");

// Fits at all, the one figure a start is refused on (local-model-fit.ts): the sandbox's memory, less what the other
// slot's model holds, which this start does not free. The connect view's offers are held to full speed as well, so it
// never offers what this refuses.
class NotEnoughMemory extends Error {}

const admitModel = async (path: string, { slot, window }: Serving): Promise<void> => {
    const [weightsBytes, budget, held] = await Promise.all([fileSize(path), localModelBudget(), heldByLocalModels()]);
    const estimated = estimatedModelMemory(weightsBytes, window);
    const beside = slot === "decisions" ? held.chat : held.decisions;
    // Zero is a budget nobody could measure, which admits anything; a measured one stays above it however full it is.
    const left = budget.budgetBytes <= 0 ? 0 : Math.max(1, budget.budgetBytes - beside);
    if (!fitsBudget(left, weightsBytes, window)) {
        throw new NotEnoughMemory(
            `model start refused before it could exhaust the sandbox: ${gb(estimated)} estimated for weights + ${localModelWindowLabel(window)} KV cache, but the sandbox's memory allows ${gb(left)}. Reduce the conversation window or choose smaller weights.`,
        );
    }
};

const serializeServerSwitch = async (work: () => Promise<void>): Promise<void> => {
    const previous = serverSwitch;
    let release!: () => void;
    serverSwitch = new Promise<void>((resolve) => {
        release = resolve;
    });
    await previous;
    try {
        await work();
    } finally {
        release();
    }
};

const stopOtherServers = async (ctx: CapabilityCtx, id: string, slot: Slot): Promise<void> => {
    const others = (await ctx.capabilities.list()).filter(
        (capability) => capability.kind === "localmodel" && capability.id !== id && servingOf(capability.config).slot === slot,
    );
    for (const other of others) {
        stopWatching(other.id);
        // one serving model in a slot is the invariant this loop establishes
        await ctx.panels.stop(localModelPanelKey(other.id));
        // A stopped endpoint must not stay routable just because its last catalog survived on disk.
        // paired with the panel stop above
        await ctx.endpointModels.forget(other.id);
    }
};

// llama-server's own readiness: /health answers 503 while loading, 200 once serving. Short timeout, since status runs
// on the entry's poll clock.
const serverHealthy = async (port: number): Promise<boolean> =>
    fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) }).then(
        (response) => response.ok,
        () => false,
    );

const startServer = async (ctx: CapabilityCtx, id: string, path: string, serving: Serving): Promise<void> => {
    const key = localModelPanelKey(id);
    asleep.delete(id);
    // Stop-then-start, not a no-op: the panel can't say which weights or window the running process has.
    await ctx.panels.stop(key);
    await ctx.panels.start(key, { command: serverCommand(path, localModelPort(id), serving), cwd: ctx.workspace.root });
};

// Polls /health rather than awaiting the process: "up" and "loaded" differ by minutes, and only loaded lets the catalog
// publish. Ends on a dead panel too, or a 20-minute ceiling; false is a real answer, not a throw.
const SERVING_CEILING_MS = 20 * 60_000;
const SERVING_POLL_MS = 2_000;

const waitUntilServing = async (ctx: CapabilityCtx, id: string, signal: AbortSignal): Promise<boolean> => {
    const deadline = Date.now() + SERVING_CEILING_MS;
    const port = localModelPort(id);
    // allow(product-polling): llama-server tells it has loaded only by answering /health 200; bounded by the load, ended by a dead panel
    while (!signal.aborted && Date.now() < deadline) {
        if (await serverHealthy(port)) {
            return true;
        }
        if (!ctx.panels.running(localModelPanelKey(id))) {
            return false;
        }
        await sleep(SERVING_POLL_MS, { signal });
    }
    return false;
};

// Held outside `jobs` on purpose: folding it in would block a second Update on the whole load via `jobs.has`.
const servings = new Map<string, AbortController>();

const syncWhenServing = (ctx: CapabilityCtx, id: string, slot: Slot, path: string): void => {
    servings.get(id)?.abort();
    const abort = new AbortController();
    servings.set(id, abort);
    void waitUntilServing(ctx, id, abort.signal)
        .then(async (serving) => {
            if (serving && !abort.signal.aborted) {
                await ctx.syncEndpoints();
                // Read once it serves, which queues a chat model's tool-call test (endpoint-tool-calls.ts) whether or not
                // a translator sync read it just now.
                const { others = [] } = await ctx.endpointModels.models(id, localModelEndpointConfig(id));
                const [decider] = others;
                if (slot === "decisions" && decider !== undefined && decisionMsOf(basename(path)) === undefined) {
                    await measureDecisions(basename(path), localModelEndpointConfig(id), decider.id);
                }
            }
        })
        .catch((error: unknown) => {
            ctx.logger.warn(`localmodel ${id}: ${errorMessage(error)}`);
        })
        .finally(() => {
            if (servings.get(id) === abort) {
                servings.delete(id);
            }
        });
};

// Stops the watcher for an entry going away; separate from the job's abort since the watcher outlives the job (runs
// until serving, not just spawning).
const stopWatching = (id: string): void => {
    servings.get(id)?.abort();
    servings.delete(id);
};

// Fetches, serves, then syncs the translator once actually serving: the route's sync ran too early to say so, and
// nothing else re-checks. Never throws. A second Update of the same choice joins the job already in flight; another model
// or window, or an entry removed and added again, replaces it, or that job would serve what the entry no longer names.
const startInBackground = (ctx: CapabilityCtx, id: string, source: LocalModelSource, destination: string, serving: Serving): void => {
    // Most recently restored or updated entry owns its slot.
    selected.set(serving.slot, id);
    const what = `${destination} ${serving.slot} ${serving.window}`;
    const running = jobs.get(id);
    if (running?.what === what && !running.abort.signal.aborted) {
        return;
    }
    running?.abort.abort();
    failures.delete(id);
    const abort = new AbortController();
    jobs.set(id, { what, abort });
    void (async () => {
        if (!(await weightsReady(destination))) {
            await ensureWeights(source, destination);
        }
        // Before a start, never after: free for weights this cache hashed as they arrived, one read for weights fetched
        // before the pin, and a mismatch deletes them rather than serving them.
        await verifyWeights(source, destination);
        if (abort.signal.aborted) {
            return;
        }
        await serializeServerSwitch(async () => {
            // A newer selection while this download ran wins the serving slot; the bytes stay cached regardless.
            if (abort.signal.aborted || selected.get(serving.slot) !== id) {
                return;
            }
            await admitModel(destination, serving);
            await stopOtherServers(ctx, id, serving.slot);
            await startServer(ctx, id, destination, serving);
            syncWhenServing(ctx, id, serving.slot, destination);
        });
    })()
        .catch((error: unknown) => {
            // An aborted job isn't a failure: the entry that would show it is the one being removed.
            if (abort.signal.aborted) {
                return;
            }
            const message = errorMessage(error);
            failures.set(id, { message, ...(error instanceof NotEnoughMemory ? { code: LOCAL_MODEL_CODES.memory } : {}) });
            ctx.logger.warn(`localmodel ${id}: ${message}`);
        })
        .finally(() => {
            if (jobs.get(id)?.abort === abort) {
                jobs.delete(id);
            }
        });
};

// Not an error: a small window is a deliberate trade, but silence would hide that every full turn then fails in
// context-budget.ts. Two lengths for two surfaces (a table cell vs the add's log line), not two different facts.
const windowNote = (window: number): string => (fitsAgentTurn(window) ? "" : ", quick jobs only");

const windowAdvice = (window: number): string =>
    fitsAgentTurn(window)
        ? ""
        : " — enough for the one-shot helper jobs (titles, commit messages), not for a full agent turn, whose tools and instructions fill a window this size on their own. Raise it on the entry to chat with this model.";

// Whether another entry is fed by the same weights file, keyed on the resolved path; decides if removing this one may
// stop the download.
const sharesWeights = async (ctx: CapabilityCtx, id: string, destination: string): Promise<boolean> =>
    (await ctx.capabilities.list()).some((capability: Capability) => {
        if (capability.kind !== "localmodel" || capability.id === id) {
            return false;
        }
        const other = localModelSource(capability.config);
        return other !== undefined && weightsPath(ctx, other) === destination;
    });

export const localModelHandler: CapabilityHandler = {
    // Nothing here is a credential: weights are public bytes, the server answers loopback unauthenticated.
    echo: (config) => {
        const model = config as LocalModelConfig;
        return {
            model: model.model,
            ...(model.url !== undefined ? { url: model.url } : {}),
            context: model.context,
            ...(model.contextTokens !== undefined ? { contextTokens: model.contextTokens } : {}),
            ...opt("profile", model.profile),
        };
    },
    // Engine pack composes to nothing on a standard image (already baked), the install itself on a core image.
    fragment: async () => packFragment("llamacpp"),
    async *apply(ctx, id, config) {
        const model = config as LocalModelConfig;
        const source = localModelSource(model);
        if (source === undefined) {
            throw new Error(
                model.model === "custom"
                    ? "A custom model needs its GGUF URL, fill in the link field on the entry."
                    : `"${model.model}" doesn't name a Hugging Face file (owner/repo/file.gguf), pick a model from the list or use a custom URL.`,
            );
        }
        if (await llamaServerMissing()) {
            yield (await pathExists("/opt/sandbox"))
                ? {
                      kind: "log" as const,
                      message: `Stored ${id}, this image doesn't carry llama-server yet. Rebuild the sandbox from the Environment entry; the model downloads and starts with the rebuild.`,
                  }
                : { kind: "log" as const, message: `Stored ${id}, no llama-server in this dev run; the model serves in a real sandbox container.` };
            return;
        }
        const path = weightsPath(ctx, source);
        const held = await weightsReady(path);
        const serving = servingOf(model);
        startInBackground(ctx, id, source, path, serving);
        // Named here, while fresh: the memory cost, the turn-fits check, and the silent "custom" fallback. A decision
        // model holds no conversation, so its window is nobody's choice to weigh.
        if (serving.slot === "chat") {
            yield { kind: "log", message: `Conversation window: ${localModelWindowLabel(serving.window)} tokens${windowAdvice(serving.window)}` };
        }
        // Last line from apply; everything after this is `status`, the surface that survives a refresh.
        yield {
            kind: "log",
            message: held
                ? `Starting llama-server for ${localModelLabel(model)}; the connection's row says when it is serving, and its output is in the background processes list.`
                : `Downloading ${source.file} in the background. The connection's row shows how far along it is and starts serving when it lands, so you can leave this page.`,
        };
    },
    status: async (ctx, id, config) => {
        const model = config as LocalModelConfig;
        const source = localModelSource(model);
        if (source === undefined) {
            return { state: "error", detail: "no model named, edit the entry" };
        }
        const path = weightsPath(ctx, source);
        // Progress first, by path: the download is the long pole, and the reason this entry polls at all.
        const inFlight = weightsProgress(path);
        if (inFlight !== undefined) {
            return {
                state: "pending",
                detail: inFlight.total > 0 ? `downloading ${gb(inFlight.received)} / ${gb(inFlight.total)}` : "downloading",
                settling: true,
                ...(inFlight.total > 0 ? { progress: { received: Math.min(inFlight.received, inFlight.total), total: inFlight.total } } : {}),
            };
        }
        // What the background job would have thrown, if the add were still listening.
        const failure = failures.get(id);
        if (failure !== undefined) {
            return { state: "error", detail: failure.message, ...opt("code", failure.code) };
        }
        if (await llamaServerMissing()) {
            return { state: "pending", detail: "rebuild required" };
        }
        if (await serverHealthy(localModelPort(id))) {
            const { slot, window } = servingOf(model);
            if (slot === "decisions") {
                return { state: "active", detail: `${localModelLabel(model)} · decisions` };
            }
            // Window joins the model name: two rows on the same weights can be a working agent or a helper-only rung.
            return { state: "active", detail: `${localModelLabel(model)} · ${localModelWindowLabel(window)} window${windowNote(window)}` };
        }
        const held = await weightsReady(path);
        // No progress yet means the connection hasn't opened; `held` says whether this is loading or still fetching.
        if (jobs.has(id) || ctx.panels.running(localModelPanelKey(id))) {
            return { state: "pending", detail: held ? "loading the model" : "fetching the model, gigabytes, leave it running", settling: true };
        }
        const slotHolder = selected.get(servingOf(model).slot);
        if (slotHolder !== undefined && slotHolder !== id) {
            return { state: "pending", detail: "standby; press Update to make this the active local model" };
        }
        if (!held) {
            return { state: "pending", detail: "weights not downloaded, press Update to fetch them" };
        }
        if (asleep.has(id)) {
            return { state: "inactive", detail: "unloaded while nobody used it, the next message to it loads it again", code: LOCAL_MODEL_CODES.asleep };
        }
        return { state: "error", detail: "llama-server not running, press Update to start it", code: LOCAL_MODEL_CODES.stopped };
    },
    // Weights and any part file stay, janitor's to clean; the catalog entry goes, so a re-added name doesn't inherit a
    // stale list. The job always stops; the download only if no other entry shares its file.
    remove: async (ctx, id, config) => {
        const { slot } = servingOf(config as LocalModelConfig);
        if (selected.get(slot) === id) {
            selected.delete(slot);
        }
        jobs.get(id)?.abort.abort();
        stopWatching(id);
        failures.delete(id);
        asleep.delete(id);
        await ctx.panels.stop(localModelPanelKey(id));
        await ctx.endpointModels.forget(id);
        const source = localModelSource(config as LocalModelConfig);
        if (source === undefined) {
            return;
        }
        const path = weightsPath(ctx, source);
        if (!(await sharesWeights(ctx, id, path))) {
            abortWeights(path);
        }
    },
    // id keys the panel, port and catalog; weights key by file name and carry over untouched. Stops the old server and
    // catalog; re-apply starts the new.
    rename: {
        carry: async (ctx, from) => {
            jobs.get(from)?.abort.abort();
            stopWatching(from);
            failures.delete(from);
            await ctx.panels.stop(localModelPanelKey(from));
            await ctx.endpointModels.forget(from);
        },
    },
};

// The llama-server for one entry, found by the port it was told to bind. The panel manager knows a tmux session, not
// a pid, and the port is the one thing the command line is guaranteed to carry.
const serverPidOf = async (port: number): Promise<number | undefined> => (await llamaServerProcesses()).find((server) => server.port === port)?.pid;

const cpuTicksOf = async (pid: number): Promise<number | undefined> =>
    readFile(`/proc/${pid}/stat`, "utf8")
        .then((stat) => parseProcStat(stat)?.cpuTicks)
        .catch(() => undefined);

// Kept across sweeps: when each server's CPU time last moved faster than its own housekeeping (advanceIdle's busy
// floor). Cleared for a server that stops, by advanceIdle.
let idleSamples: ReadonlyMap<string, IdleSample> = new Map();

// Stops a served model that has done no work for `idleMs`. The weights and the KV cache are the largest resident
// thing in an otherwise quiet sandbox, and the next turn that wants this model wakes it through wakeLocalModel.
export const unloadIdleLocalModels = async (ctx: CapabilityCtx, idleMs: number): Promise<readonly string[]> => {
    const entries = (await ctx.capabilities.list()).flatMap((capability) => (capability.kind === "localmodel" ? [capability] : []));
    const observed = new Map<string, number>();
    await Promise.all(
        entries.map(async (entry) => {
            if (!ctx.panels.running(localModelPanelKey(entry.id))) {
                return;
            }
            const pid = await serverPidOf(localModelPort(entry.id));
            const ticks = pid === undefined ? undefined : await cpuTicksOf(pid);
            if (ticks !== undefined) {
                observed.set(entry.id, ticks);
            }
        }),
    );
    const { next, idle } = advanceIdle(idleSamples, observed, Date.now(), idleMs);
    idleSamples = next;
    await Promise.all(
        idle.map(async (id) => {
            // The watcher first: it polls /health, and a stop it did not expect reads to it as a load that failed.
            stopWatching(id);
            await ctx.panels.stop(localModelPanelKey(id));
            asleep.add(id);
            ctx.logger.info(`localmodel ${id}: unloaded after ${Math.round(idleMs / 60_000)} idle minutes, it reloads on the next turn that asks`);
        }),
    );
    return idle;
};

// Brings back a model that idle-unload stopped, and waits, bounded, for it to serve. Returns whether it is serving.
// Never throws and never starts a download: weights that are not on disk are a different problem with its own card,
// and a turn must not sit behind gigabytes.
export const wakeLocalModel = async (ctx: CapabilityCtx, id: string, timeoutMs: number): Promise<boolean> => {
    try {
        if (await serverHealthy(localModelPort(id))) {
            return true;
        }
        const capability = await ctx.capabilities.get(id);
        if (capability?.kind !== "localmodel") {
            return false;
        }
        const source = localModelSource(capability.config as LocalModelConfig);
        if (source === undefined) {
            return false;
        }
        const path = weightsPath(ctx, source);
        if (!(await weightsReady(path)) || (await llamaServerMissing())) {
            return false;
        }
        const serving = servingOf(capability.config);
        if (!(await weightsTrusted(source, path))) {
            // Weights fetched before the pin are read once before they serve. The full start does that in the
            // background, and this turn waits on it no longer than a wake may: hashing gigabytes is not a turn's to hold.
            startInBackground(ctx, id, source, path, serving);
        } else if (!ctx.panels.running(localModelPanelKey(id))) {
            await startServer(ctx, id, path, serving);
        }
        return await waitUntilServing(ctx, id, AbortSignal.timeout(timeoutMs));
    } catch (error) {
        ctx.logger.warn(`localmodel ${id}: wake failed, ${errorMessage(error)}`);
        return false;
    }
};

// Boot restore: the server dies with the container while manifest and weights survive on /work; every entry restarts,
// resuming an unfinished download from its last byte. Best-effort: failures surface on the entry, never the boot path.
export const startLocalModelsIfEnabled = async (ctx: CapabilityCtx): Promise<void> => {
    const entries = (await ctx.capabilities.list()).flatMap((capability) => (capability.kind === "localmodel" ? [capability] : []));
    if (entries.length === 0 || (await llamaServerMissing())) {
        return;
    }
    for (const entry of entries) {
        const source = localModelSource(entry.config);
        if (source === undefined) {
            continue;
        }
        const serving = servingOf(entry.config);
        if (!ctx.panels.running(localModelPanelKey(entry.id))) {
            startInBackground(ctx, entry.id, source, weightsPath(ctx, source), serving);
        } else if (serving.slot === "decisions") {
            // Adopted from the last daemon, which took its measured speed with it.
            syncWhenServing(ctx, entry.id, serving.slot, weightsPath(ctx, source));
        }
    }
};
