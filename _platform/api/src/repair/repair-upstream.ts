import type { Config } from "../config.js";

/* WHICH KEYS AND MODELS A REPAIR TURN USES, AND HOW IT WALKS THEM (2026-12-21). Until today this code was the free
 * trial's key pool and model ladder, which Repair borrowed. The trial is gone (the owner's decision: people use the AI
 * plan they already have), so only what a Repair turn uses is kept here. A Repair turn built a fresh pool for every
 * request, so the trial's memory across calls (quarantined keys, cooling models, health, the capability listing's
 * cache) never reached it and was not carried over. */

// Strips a trailing `# comment`: a dotenv loader keeps everything after `=`, but a compose/Komodo/`export` value never
// passes a dotenv parser, so the comment must be stripped here. A comment-only value reads as empty.
const withoutInlineComment = (raw: string): string => {
    const text = raw.trimStart();
    if (text.startsWith(`#`)) {
        return ``;
    }
    const comment = text.search(/\s#/);
    return comment === -1 ? text : text.slice(0, comment);
};

// Comma-separated list with no spaces in an entry; the keys and the models parse the same way.
export const listed = (raw: string): string[] =>
    withoutInlineComment(raw)
        .split(`,`)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ``);

// REPAIR_KEYS, else TRIAL_KEYS: Repair shared the trial's keys while the trial ran, and a deployment that set only
// those keeps Repair with no change to its environment.
export const repairKeys = (config: Config): string[] => {
    const own = listed(config.repair.keys);
    return own.length > 0 ? own : listed(config.trial.keys);
};

// Aliases, not pinned ids: a pin gets retired out from under a free key. Flash first (the only tier with real free
// quota), Lite as fallback. REPAIR_MODELS (else TRIAL_MODELS) replaces this wholesale, for another upstream.
const DEFAULT_MODELS: readonly string[] = [`gemini-flash-latest`, `gemini-flash-lite-latest`];

export const repairModels = (config: Config): readonly string[] => {
    const own = listed(config.repair.models);
    const declared = own.length > 0 ? own : listed(config.trial.models);
    return declared.length > 0 ? declared : DEFAULT_MODELS;
};

// True for a status worth trying the next key on (401/403/429/5xx); anything else is about this request and fails
// identically everywhere.
export const poolRefused = (status: number): boolean => status === 401 || status === 403 || status === 429 || status >= 500;

export type Fetcher = typeof fetch;

// The attempt timeout covers response headers only: past any healthy answer, but short enough to abandon a hung one
// while the reader waits. The deadline spans the whole walk, so a dead first model can't use up the fallback's chance.
const ATTEMPT_TIMEOUT_MS = 20_000;
const WALK_DEADLINE_MS = 60_000;

const responseWithin = async (fetchFn: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<Response | undefined> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
            controller.abort();
            resolve(undefined);
        }, timeoutMs);
    });
    const requested = Promise.resolve()
        .then(() => fetchFn(url, { ...init, signal: controller.signal }))
        // allow(silent-catch): a fetch that failed is a model that said nothing, which the walk answers by moving on.
        .catch(() => undefined);
    try {
        return await Promise.race([requested, expired]);
    } finally {
        clearTimeout(timer);
    }
};

export interface RepairCall {
    readonly url: string;
    readonly keys: readonly string[];
    // Candidate models in preference order, each its own quota bucket upstream.
    readonly models: readonly string[];
    // The request body for a given model, called once per attempt.
    readonly body: (model: string) => string;
}

/** The last response any (model, key) pair gave, or undefined when none answered at all. Walks the models in order and,
 * within each, the keys; a refusal tries the next key, and silence moves to the next model, since a model that hangs
 * hangs on every key. */
export const callRepairModel = async (fetchFn: Fetcher, call: RepairCall, now: () => number = Date.now): Promise<Response | undefined> => {
    const deadline = now() + WALK_DEADLINE_MS;
    let last: Response | undefined;
    walk: for (const model of call.models) {
        for (const key of call.keys) {
            const remaining = deadline - now();
            if (remaining <= 0) {
                break walk;
            }
            const response = await responseWithin(
                fetchFn,
                call.url,
                { method: `POST`, headers: { authorization: `Bearer ${key}`, "content-type": `application/json` }, body: call.body(model) },
                Math.min(ATTEMPT_TIMEOUT_MS, remaining),
            );
            if (response === undefined) {
                break;
            }
            // allow(silent-catch): dropping the body of an answer that was passed over is best-effort.
            await last?.body?.cancel().catch(() => undefined);
            last = response;
            if (!poolRefused(response.status)) {
                break walk;
            }
        }
    }
    return last;
};
