import { errorMessage } from "@intentic/base/errors";
import { BoundedMap } from "@intentic/base/held";
import { type CacheClock, keepWarmDueAt } from "@intentic/sandbox-contract/schemas/keep-warm";
import { asBuffer, type ByteRange, eachMember, isRecordAt, rootOf, valueEnd } from "./protocols/json-bytes.js";
import { type CacheUsage, usageIn } from "./response-usage.js";
import { isRecord, isText, type Json, toJson } from "./protocols/walk.js";

/* A RUNNING TURN'S FIVE-MINUTE CACHE, HELD ACROSS A LONG WAIT.

   A spawned child writes its prompt cache for five minutes, not an hour, since its requests come seconds apart
   (agent/providers/harness-credentials.ts SPAWNED_CACHE_TTL_ENV). On a busy night they do not: a child waiting for room
   to start a test run, for a runner or for a child of its own sends nothing until the wait ends, and then writes its
   whole context again. In 58 hours 160 such waits inside a running turn wrote 27.4 M tokens a second time (2026-12-25).

   So the turn's last request is kept as it went, and sent again with no answer asked for (`max_tokens: 0`) as its cache
   is about to expire: a cache read restarts the entry's clock and is billed a tenth or a twentieth of the input price,
   where writing it again is billed one and a quarter. The provider is sent nothing it had not just read. It goes from
   here, over no runtime, because these waits are mostly waits for memory: the refresh of an idle conversation
   (agent/run/turn/cache-keepwarm.ts) forks a whole CLI, and refuses while a turn runs.

   Only the main loop's requests: whether an in-process helper's is its last is not known here. Only while the run that
   sent it is still the conversation's and working. At most MAX_REFRESHES in a row, which reaches a wait of 25 minutes,
   past which writing the cache again has begun to cost less than going on. */

const FIVE_MINUTES_MS = 5 * 60_000;
export const MAX_REFRESHES = 5;
// Turns whose last request is kept at once, the one that asked longest ago dropped first: each holds its whole context
// again, a megabyte at the median, and the most such turns live within any ten minutes of those 58 hours was twelve.
const HELD = 24;
const SEND_TIMEOUT_MS = 60_000;

// What a request whose cache is written for an hour says somewhere among its breakpoints. In a string of the prompt's own
// the quotes are escaped, so these bytes are only ever the request's structure.
const ONE_HOUR = '"ttl":"1h"';

/** One request of a turn's main loop, as it went, and what sending it again takes. */
export interface HeldRequest {
    readonly conversationId: string;
    readonly run: string;
    readonly account: string;
    readonly body: Uint8Array;
    readonly at: number;
    /** Sends a body where the request went, as whom it went. */
    readonly send: (body: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<Response>;
    /** Whether the bytes may still go as they are: the policy that let them through has not changed since. */
    readonly allowed: () => Promise<boolean>;
}

/** A refresh that was answered, for the ledger. */
export interface CacheRefresh extends CacheUsage {
    readonly conversationId: string;
    readonly account: string;
    readonly model: string;
}

export interface CacheHoldDeps {
    /** Whether that run is still the conversation's and at work. */
    readonly working: (conversationId: string, run: string) => boolean;
    readonly refreshed: (refresh: CacheRefresh) => void;
    /** Hears why a hold ended before its turn went on, for the log. */
    readonly ended: (conversationId: string, why: string) => void;
    readonly now?: () => number;
}

export interface CacheHold {
    /** The turn's main loop sent this and was answered: its cache is held from here, the one before it let go. */
    readonly sent: (request: HeldRequest) => void;
}

const parsedAt = (bytes: Buffer, { from, to }: ByteRange): Json => toJson(JSON.parse(bytes.toString("utf8", from, to)));

const typeOf = (value: Json | undefined): string | undefined => (value !== undefined && isRecord(value) && isText(value["type"]) ? value["type"] : undefined);

/**
 * The request with no answer asked for, and the model it names. Undefined for one the API refuses in that form: thinking
 * with a budget, a tool it must call, an output format, or no `max_tokens` to put at nothing.
 */
export const refreshOf = (body: Uint8Array): { readonly body: Uint8Array<ArrayBuffer>; readonly model: string } | undefined => {
    const bytes = asBuffer(body);
    const root = rootOf(bytes);
    if (!isRecordAt(bytes, root)) {
        return undefined;
    }
    const at = new Map<string, ByteRange>();
    eachMember(bytes, root, (name, from) => {
        const to = valueEnd(bytes, from);
        at.set(name, { from, to });
        return to;
    });
    const read = (name: string): Json | undefined => {
        const range = at.get(name);
        return range === undefined ? undefined : parsedAt(bytes, range);
    };
    const model = read("model");
    const forced = typeOf(read("tool_choice"));
    const output = read("output_config");
    const most = at.get("max_tokens");
    const format = output !== undefined && isRecord(output) && output["format"] !== undefined;
    if (most === undefined || !isText(model) || typeOf(read("thinking")) === "enabled" || forced === "tool" || forced === "any" || format) {
        return undefined;
    }
    const stream = at.get("stream");
    const changes = [{ ...most, as: "0" }, ...(stream === undefined ? [] : [{ ...stream, as: "false" }])].toSorted((a, b) => a.from - b.from);
    const parts: Buffer[] = [];
    let from = 0;
    for (const change of changes) {
        parts.push(bytes.subarray(from, change.from), Buffer.from(change.as));
        from = change.to;
    }
    parts.push(bytes.subarray(from));
    return { body: Buffer.concat(parts), model };
};

interface Held {
    readonly request: HeldRequest;
    readonly timer: ReturnType<typeof setTimeout>;
}

// What one refresh found: the entry read and alive again, or why nothing is held any more.
type Outcome = { readonly kind: "warm" } | { readonly kind: "over"; readonly why?: string };

export const createCacheHold = ({ working, refreshed, ended, now = Date.now }: CacheHoldDeps): CacheHold => {
    const held = new BoundedMap<string, Held>(HELD);

    const drop = (conversationId: string): void => {
        clearTimeout(held.get(conversationId)?.timer);
        held.delete(conversationId);
    };

    const refresh = async (request: HeldRequest): Promise<Outcome> => {
        const { conversationId, run, account } = request;
        if (!working(conversationId, run) || !(await request.allowed())) {
            return { kind: "over" };
        }
        const asked = refreshOf(request.body);
        if (asked === undefined) {
            return { kind: "over" };
        }
        const answer = await request.send(asked.body, AbortSignal.timeout(SEND_TIMEOUT_MS));
        const said = await answer.text();
        const usage = usageIn(said);
        if (!answer.ok || usage === undefined) {
            return { kind: "over", why: `the provider answered ${answer.status}${answer.ok ? " without its usage" : `: ${said.slice(0, 200)}`}` };
        }
        refreshed({ conversationId, account, model: asked.model, ...usage });
        // One that wrote the prefix again found it gone; the turn's next request reads what this one wrote.
        return usage.written > usage.read ? { kind: "over", why: `the cache was already cold: ${usage.written} tokens written again` } : { kind: "warm" };
    };

    // Whether `request` is still the turn's last one: a newer one took its place while a refresh of it was on its way.
    const current = (request: HeldRequest): boolean => held.get(request.conversationId)?.request === request;

    const holdFrom = (request: HeldRequest, cache: CacheClock, left: number): void => {
        const { conversationId } = request;
        const look = async (): Promise<void> => {
            if (!current(request)) {
                return;
            }
            const at = now();
            // The daemon stood still past the expiry: a refresh now would write it all again, for a turn that may not come.
            const outcome: Outcome =
                at >= cache.at + cache.ttlMs
                    ? { kind: "over" }
                    : await refresh(request).catch((error: unknown) => ({ kind: "over" as const, why: errorMessage(error) }));
            if (outcome.kind === "over" && outcome.why !== undefined) {
                ended(conversationId, outcome.why);
            }
            if (!current(request)) {
                return;
            }
            if (outcome.kind === "over" || left <= 1) {
                drop(conversationId);
                return;
            }
            holdFrom(request, { at, ttlMs: cache.ttlMs }, left - 1);
        };
        clearTimeout(held.get(conversationId)?.timer);
        const timer = setTimeout(() => void look(), Math.max(0, keepWarmDueAt(cache) - now()));
        timer.unref();
        held.set(conversationId, { request, timer });
    };

    return {
        sent: (request) => {
            drop(request.conversationId);
            if (!asBuffer(request.body).includes(ONE_HOUR)) {
                holdFrom(request, { at: request.at, ttlMs: FIVE_MINUTES_MS }, MAX_REFRESHES);
            }
        },
    };
};
