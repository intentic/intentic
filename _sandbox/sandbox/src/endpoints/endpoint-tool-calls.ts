import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EndpointToolCalls, ToolCallCheck } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { TRIAL_ENDPOINT_ID } from "@intentic/sandbox-contract/models/agent-catalog";
import { ToolCallsVerdictSchema } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { opt } from "../opt.js";
import { cacheFile } from "../store/open-document.js";
import type { EndpointCatalog } from "./endpoint-catalog.js";
import { versionedBase } from "./endpoint-config.js";
import { type SmokeOutcome, smokeTestToolCalls } from "./endpoint-smoke.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";

// Every endpoint model's tool-call verdict (endpoint-smoke.ts), reached once and kept: stamped onto the catalog's rows
// as `toolCalls`, where a turn's harness profile reads it (a failed model runs Lean), and served to the endpoint card.
// Nothing waits on a test: a catalog read only queues the rows that have none, and a turn on an untested model runs as
// it did before there were verdicts.
//
// - One test at a time per endpoint, the rest queued: a single-slot local server evicts the prompt it caches for every
//   request beside it, and Ollama would load two models at once.
// - Kept per endpoint with the server it was made against (protocol, URL, Reasoning field) and the model list it was
//   made in, beside the catalog's own persisted list. A change to either drops the endpoint's verdicts and the
//   background tests them again; a server that is down lists what it listed last, which is no change.
// - The catalog's `forget` leaves them: a stopped local model is forgotten so it stops being routable, and the same
//   weights served again deserve the same verdict, which the server and list checks above keep honest.
// - A try that reaches nothing (down, rate-limited, refused key, out of time) keeps no verdict, and holds the endpoint's
//   background tests off for a while, so a dead server costs one request rather than one per model.

// The first rows in catalog order (newest and strongest first, the default among them) are tested unasked; any more
// wait for the owner's press. Bounds what a vendor key listing hundreds of models spends on its own.
export const BACKGROUND_TESTS_PER_ENDPOINT = 24;
// How long background tests wait after a try that reached nothing.
export const UNREACHABLE_BACKOFF_MS = 10 * 60_000;

const StoredCheckSchema = z.object({
    model: z.string(),
    verdict: ToolCallsVerdictSchema,
    reason: z.string().optional(),
    testedAt: z.number(),
});
type StoredCheck = z.infer<typeof StoredCheckSchema>;

// Checks as a list, not a record keyed by model id: an id is the server's text, and `__proto__` is a valid one.
const StoredSchema = z.object({ basis: z.string(), models: z.array(z.string()), checks: z.array(StoredCheckSchema) });
type Stored = z.infer<typeof StoredSchema>;

interface EndpointState {
    basis: string;
    models: readonly string[];
    readonly checks: Map<string, StoredCheck>;
}

// What a verdict was made against: the server and how it is asked. Not the key or headers, which reach no verdict (a
// refused key keeps none) and which nothing should copy into a file beside the catalog. The probe's own version too, so a
// change to the test request drops the verdicts the old one reached.
const SMOKE_VERSION = 2;
const basisOf = (config: EndpointConfig): string =>
    JSON.stringify([config.protocol, versionedBase(config.baseUrl), config.reasoning ?? "", SMOKE_VERSION]);

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
    left.length === right.length && left.every((id, index) => id === right[index]);

// The verdicts on disk, one file per endpoint, read once and held.
const verdictStore = (persistDir: string) => {
    const states = new Map<string, Promise<EndpointState>>();
    const fileOf = (id: string) =>
        cacheFile<Stored>(join(persistDir, `${id}.json`), { parse: (raw) => StoredSchema.safeParse(raw).data, fallback: () => ({ basis: "", models: [], checks: [] }) });
    const stateOf = (id: string): Promise<EndpointState> => {
        let state = states.get(id);
        if (state === undefined) {
            state = fileOf(id)
                .read()
                .then((stored) => ({ basis: stored.basis, models: stored.models, checks: new Map(stored.checks.map((check) => [check.model, check])) }));
            states.set(id, state);
        }
        return state;
    };
    const persist = async (id: string, state: EndpointState): Promise<void> => {
        await mkdir(dirname(join(persistDir, `${id}.json`)), { recursive: true });
        await fileOf(id).update(() => ({ basis: state.basis, models: [...state.models], checks: [...state.checks.values()] }));
    };
    // A changed server or model list starts the endpoint over; an empty list is a server not answering, not a change.
    const reconcile = async (id: string, config: EndpointConfig, rows: readonly Model[]): Promise<EndpointState> => {
        const state = await stateOf(id);
        const basis = basisOf(config);
        const ids = rows.map((row) => row.id).toSorted();
        if (state.basis === basis && (ids.length === 0 || sameList(state.models, ids))) {
            return state;
        }
        state.basis = basis;
        state.models = ids;
        state.checks.clear();
        await persist(id, state);
        return state;
    };
    return { stateOf, persist, reconcile };
};
type VerdictStore = ReturnType<typeof verdictStore>;

interface Job {
    readonly model: Model;
    readonly config: EndpointConfig;
    readonly basis: string;
    // Pressed for by the owner: ahead of background tests, and immune to the backoff.
    readonly asked: boolean;
}

interface Lane {
    queue: Job[];
    running: string | undefined;
    draining: Promise<void> | undefined;
    backoffUntil: number;
    // Why the last try at a model reached nothing, until a verdict replaces it.
    readonly missed: Map<string, string>;
}

export interface EndpointToolCallsOptions {
    readonly fetchImpl: typeof fetch;
    readonly log?: (fields: { readonly endpoint: string; readonly model: string; readonly outcome: SmokeOutcome["kind"] }, message: string) => void;
    readonly now?: () => number;
    // Overrides each request's own timeout; a test's knob.
    readonly timeoutMs?: number;
}

// Each endpoint's queue, run one test at a time, and what each outcome does to the store.
const testLanes = (store: VerdictStore, options: EndpointToolCallsOptions) => {
    const now = options.now ?? Date.now;
    const lanes = new Map<string, Lane>();
    const laneOf = (id: string): Lane => {
        let lane = lanes.get(id);
        if (lane === undefined) {
            lane = { queue: [], running: undefined, draining: undefined, backoffUntil: 0, missed: new Map() };
            lanes.set(id, lane);
        }
        return lane;
    };
    const record = async (id: string, lane: Lane, job: Job, outcome: SmokeOutcome): Promise<void> => {
        const model = job.model.id;
        const log = (message: string) => options.log?.({ endpoint: id, model, outcome: outcome.kind }, message);
        if (outcome.kind === "unreachable") {
            lane.missed.set(model, outcome.reason);
            if (!job.asked) {
                lane.backoffUntil = now() + UNREACHABLE_BACKOFF_MS;
                lane.queue = lane.queue.filter((queued) => queued.asked);
            }
            log(`tool-call test reached nothing: ${outcome.reason}`);
            return;
        }
        lane.missed.delete(model);
        const state = await store.stateOf(id);
        // Made against a server or a list that has since changed: the background asks again under the new one.
        if (state.basis !== job.basis || !state.models.includes(model)) {
            return;
        }
        const reason = outcome.kind === "failed" ? outcome.reason : undefined;
        state.checks.set(model, { model, verdict: outcome.kind, ...opt("reason", reason), testedAt: now() });
        await store.persist(id, state);
        log(reason === undefined ? "tool-call test passed" : `tool-call test failed, its turns run Lean: ${reason}`);
    };
    const drain = (id: string): void => {
        const lane = laneOf(id);
        if (lane.draining !== undefined) {
            return;
        }
        lane.draining = (async () => {
            for (let job = lane.queue.shift(); job !== undefined; job = lane.queue.shift()) {
                lane.running = job.model.id;
                // "Testing now" and each verdict reach the connection's card on the push, not on its next ask.
                publishRuntimeChange("endpoints");
                const outcome = await smokeTestToolCalls(job.config, job.model, { fetchImpl: options.fetchImpl, ...opt("timeoutMs", options.timeoutMs) });
                lane.running = undefined;
                await record(id, lane, job, outcome);
                publishRuntimeChange("endpoints");
            }
        })().finally(() => {
            lane.running = undefined;
            lane.draining = undefined;
        });
        // allow(silent-catch): a verdict that could not be written is asked for again on a later read; the lane must not die with it.
        lane.draining.catch(() => undefined);
    };
    const enqueue = (id: string, jobs: readonly Job[]): void => {
        const lane = laneOf(id);
        for (const job of jobs) {
            if (job.asked) {
                lane.missed.delete(job.model.id);
                const firstBackground = lane.queue.findIndex((queued) => !queued.asked);
                lane.queue.splice(firstBackground === -1 ? lane.queue.length : firstBackground, 0, job);
            } else if (now() >= lane.backoffUntil) {
                lane.queue.push(job);
            }
        }
        drain(id);
    };
    return { lanes, laneOf, enqueue };
};

export interface EndpointToolCallsService {
    // The catalog with each row's verdict on it; reading it queues a background test for each row with none.
    readonly watch: (catalog: EndpointCatalog) => EndpointCatalog;
    readonly read: (id: string) => Promise<EndpointToolCalls>;
    // Queues one model ahead of the background, a fresh test even where it has a verdict, and answers at once.
    readonly test: (id: string, config: EndpointConfig, model: Model) => Promise<EndpointToolCalls>;
    // Resolves once the endpoint has nothing queued or running.
    readonly idle: (id: string) => Promise<void>;
}

export const createEndpointToolCalls = (persistDir: string, options: EndpointToolCallsOptions): EndpointToolCallsService => {
    const store = verdictStore(persistDir);
    const { lanes, laneOf, enqueue } = testLanes(store, options);
    const testingOf = (lane: Lane, queued: ReadonlySet<string>, model: string): ToolCallCheck["testing"] =>
        lane.running === model ? "now" : queued.has(model) ? "queued" : undefined;
    const isPending = (lane: Lane, model: string): boolean => lane.running === model || lane.queue.some((job) => job.model.id === model);

    const read = async (id: string): Promise<EndpointToolCalls> => {
        const state = await store.stateOf(id);
        const lane = laneOf(id);
        const queued = new Set(lane.queue.map((job) => job.model.id));
        // What is under way first, in the order it runs, then what is known.
        const models = new Set([...(lane.running === undefined ? [] : [lane.running]), ...queued, ...state.checks.keys(), ...lane.missed.keys()]);
        const checks = [...models].map((model): ToolCallCheck => {
            const check = state.checks.get(model);
            return {
                model,
                ...opt("verdict", check?.verdict),
                ...opt("reason", check?.reason ?? lane.missed.get(model)),
                ...opt("testedAt", check?.testedAt),
                ...opt("testing", testingOf(lane, queued, model)),
            };
        });
        return { checks };
    };

    return {
        watch: (catalog) => ({
            models: async (id, config) => {
                const listed = await catalog.models(id, config);
                // The trial's every request spends the owner's allowance, and the platform picks what serves it.
                if (id === TRIAL_ENDPOINT_ID) {
                    return listed;
                }
                const state = await store.reconcile(id, config, listed.models);
                const lane = laneOf(id);
                const basis = basisOf(config);
                const untested = listed.models
                    .filter((row) => row.helperOnly === undefined)
                    .slice(0, BACKGROUND_TESTS_PER_ENDPOINT)
                    .filter((row) => !state.checks.has(row.id) && !isPending(lane, row.id));
                if (untested.length > 0) {
                    enqueue(
                        id,
                        untested.map((model) => ({ model, config, basis, asked: false })),
                    );
                }
                const stamped = listed.models.map((row) => {
                    const check = state.checks.get(row.id);
                    return check === undefined ? row : { ...row, toolCalls: check.verdict };
                });
                return { ...listed, models: stamped };
            },
            forget: async (id) => {
                laneOf(id).queue = [];
                await catalog.forget(id);
            },
        }),
        read,
        test: async (id, config, model) => {
            const lane = laneOf(id);
            if (lane.running !== model.id) {
                lane.queue = lane.queue.filter((job) => job.model.id !== model.id);
                enqueue(id, [{ model, config, basis: basisOf(config), asked: true }]);
            }
            return read(id);
        },
        idle: async (id) => {
            for (let draining = lanes.get(id)?.draining; draining !== undefined; draining = lanes.get(id)?.draining) {
                // allow(silent-catch): a lane that failed is idle all the same, which is all this waits for.
                await draining.catch(() => undefined);
            }
        },
    };
};
