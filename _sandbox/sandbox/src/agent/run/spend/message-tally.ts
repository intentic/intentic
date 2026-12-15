import { randomUUID } from "node:crypto";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { opt } from "../../../opt.js";
import { turnPulseOf } from "../turn/turn-pulse.js";
import type { TokenCounts } from "./burn-weight.js";
import { meterTokens } from "./token-meter.js";
import { usdOf } from "./usd-rates.js";

/* WHAT A CLAUDE CODE STREAM SPENT, as its messages and its results say it (agent/run/harness/claude-code-stream.ts's accounting).

   The CLI hands every model message on with the request's usage, the in-process helpers' messages too, and may hand
   one message on more than once (once per content block, each carrying the usage as it then stood). Counted by message
   id, as the most each kind reached, so a message read twice is counted once and one whose output grew between two
   readings adds only the growth; each addition goes onto the live meter (token-meter.ts) as it arrives. A result
   reports the turn's own accounting, which is the usage frame the ledger is written from; what was counted since the
   last result is the spend no result reported. A stream the CLI ended on a spent allowance has no result at all, and
   ten children that had worked fifty minutes each were filed at no tokens that way (2026-10-20): its spend is said from
   here instead (`owedFrames`).

   A STREAM CUT OFF WHOLE SAYS NOTHING AT ALL, owed frames included: a runner restarting under its turn ended it with
   neither, and its parent filed 2244 s of work at no tokens (2026-12-14). So what it counts also goes out as it counts
   it: a `spend` frame after each message that added something, the stream's running total under an id of its own,
   which the result and owed frames name as the stream they account for. The parent books what these counted that no
   usage frame accounted for (settle/runner-spend.ts).

   AN OWED FRAME IS PRICED where it can be: what was counted since the last result is kept per model too, and priced at
   the rate results taught this daemon for each (usd-rates.ts). A turn a provider outage ended after an hour, with eight
   subagents' work in it, was filed at $0 while it had spent about $13 (2026-12-15, #74). Where any model it spent on has
   no rate yet, the frame stays tokens only and its row reads as unpriced. */

/** One message's usage, as the Messages API names it. */
export interface MessageUsage {
    readonly input_tokens?: number | null;
    readonly output_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly cache_creation_input_tokens?: number | null;
}

/** A result's accounting, the fields of the SDK's result message it reads. */
export interface ResultAccounting {
    readonly usage?: MessageUsage | undefined;
    readonly total_cost_usd?: number | undefined;
    readonly duration_ms?: number | undefined;
    readonly num_turns?: number | undefined;
}

/** What the stream measured of its own first request and prompt, stamped on each result's frame. */
export interface ResultStamps {
    readonly opening?: { readonly read: number; readonly written: number } | undefined;
    readonly fingerprint?: string | undefined;
}

type Counted = { input: number; output: number; cacheRead: number; cacheWrite: number };

const zero = (): Counted => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

const isEmpty = (counts: Counted): boolean => counts.input === 0 && counts.output === 0 && counts.cacheRead === 0 && counts.cacheWrite === 0;

const countedOf = (usage: MessageUsage): Counted => ({
    input: usage.input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
});

const combined = (left: Counted, right: Counted, pick: (a: number, b: number) => number): Counted => ({
    input: pick(left.input, right.input),
    output: pick(left.output, right.output),
    cacheRead: pick(left.cacheRead, right.cacheRead),
    cacheWrite: pick(left.cacheWrite, right.cacheWrite),
});

export class MessageTally {
    // The id its `spend` frames and the usage frames that account for them carry.
    readonly stream = randomUUID();
    // The most each message reached so far, by id.
    private readonly seen = new Map<string, Counted>();
    // What was counted since the last result reported its own accounting, and the same split by the model that spent it
    // (a message naming none under "", which no rate prices).
    private since: Counted = zero();
    private sinceByModel = new Map<string, Counted>();
    // Everything counted, never reset: what each `spend` frame says.
    private total: Counted = zero();
    // The query's running total as of the last result, in USD: the SDK reports that total, a frame only its growth.
    private spentUsd: number;

    // `conversationId` is whose meter the messages go on (none for a turn with no conversation); `carriedCostUsd` what a
    // resumed session already spent, which its first result counts again.
    constructor(
        private readonly conversationId: string | undefined,
        carriedCostUsd = 0,
    ) {
        this.spentUsd = carriedCostUsd;
    }

    /** A message's usage as it stands now; answers what it adds to what was already counted, or undefined for nothing new.
     *  `model` is the model the message names, which prices it if the stream ends owing it. */
    take(id: string | undefined, usage: MessageUsage | undefined, model?: string): TokenCounts | undefined {
        if (usage === undefined) {
            return undefined;
        }
        const now = countedOf(usage);
        // A message with no id cannot be told from its own re-reading: counted once, as it comes.
        const before = id === undefined ? zero() : (this.seen.get(id) ?? zero());
        const added = combined(now, before, (current, earlier) => Math.max(0, current - earlier));
        if (id !== undefined) {
            this.seen.set(id, combined(now, before, Math.max));
        }
        if (isEmpty(added)) {
            return undefined;
        }
        this.since = combined(this.since, added, (sum, more) => sum + more);
        const key = model ?? "";
        this.sinceByModel.set(key, combined(this.sinceByModel.get(key) ?? zero(), added, (sum, more) => sum + more));
        this.total = combined(this.total, added, (sum, more) => sum + more);
        if (this.conversationId !== undefined) {
            meterTokens(turnPulseOf(this.conversationId), added);
        }
        return added;
    }

    /** Everything the stream counted so far, as its `spend` frame; sent after each message `take` found something new in. */
    spendFrame(): Extract<AgentEvent, { kind: "spend" }> {
        const { input, output, cacheRead, cacheWrite } = this.total;
        return { kind: "spend", stream: this.stream, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheCreationTokens: cacheWrite };
    }

    /** A result's usage frame, where the SDK reported any: what was counted before it is that result's, not owed any more. */
    *resultFrames(message: ResultAccounting, stamps: ResultStamps = {}): Generator<AgentEvent> {
        // Only surface accounting when the SDK actually reported it; an empty frame on every turn would be noise.
        if (message.usage === undefined && message.total_cost_usd === undefined) {
            return;
        }
        // A crash's result may carry zeroed values (the SDK says so): one reporting no spend over messages that spent
        // accounts for nothing, so what they spent goes on as owed, priced where it can be, rather than filed at $0.
        if (message.total_cost_usd === 0 && !isEmpty(this.since)) {
            yield* this.owedFrames();
            return;
        }
        this.since = zero();
        this.sinceByModel = new Map();
        yield {
            kind: "usage",
            ...opt("costUsd", this.spentSince(message.total_cost_usd)),
            ...opt("inputTokens", message.usage?.input_tokens ?? undefined),
            ...opt("outputTokens", message.usage?.output_tokens ?? undefined),
            ...opt("cacheReadTokens", message.usage?.cache_read_input_tokens ?? undefined),
            ...opt("cacheCreationTokens", message.usage?.cache_creation_input_tokens ?? undefined),
            ...opt("durationMs", message.duration_ms),
            ...opt("numTurns", message.num_turns),
            ...opt("openingCacheReadTokens", stamps.opening?.read),
            ...opt("openingCacheCreationTokens", stamps.opening?.written),
            ...opt("promptFingerprint", stamps.fingerprint),
            ...this.named(),
        };
    }

    /** What was counted since the last result, once, as a usage frame: the spend a stream that ended without one still owes. */
    *owedFrames(): Generator<AgentEvent> {
        const owed = this.since;
        const costUsd = this.owedUsd();
        this.since = zero();
        this.sinceByModel = new Map();
        if (isEmpty(owed)) {
            return;
        }
        yield {
            kind: "usage",
            ...opt("costUsd", costUsd),
            inputTokens: owed.input,
            outputTokens: owed.output,
            cacheReadTokens: owed.cacheRead,
            cacheCreationTokens: owed.cacheWrite,
            ...this.named(),
        };
    }

    // What the owed tokens cost at each model's learned rate; undefined where any of them has none.
    private owedUsd(): number | undefined {
        let total = 0;
        for (const [model, counts] of this.sinceByModel) {
            if (isEmpty(counts)) {
                continue;
            }
            const usd = model === "" ? undefined : usdOf(model, { input: counts.input, output: counts.output, cacheRead: counts.cacheRead, cacheWrite: counts.cacheWrite });
            if (usd === undefined) {
                return undefined;
            }
            total += usd;
        }
        return total;
    }

    // The stream a usage frame accounts for, named once it sent a `spend` frame there is to account for.
    private named(): { readonly stream?: string } {
        return isEmpty(this.total) ? {} : { stream: this.stream };
    }

    // This result's own spend, off the running total the SDK reports: carried in from a resumed transcript, cumulative
    // across results. A total below the last means the count started over (a /clear, a zeroed crash result).
    private spentSince(total: number | undefined): number | undefined {
        if (total === undefined) {
            return undefined;
        }
        const previous = total < this.spentUsd ? 0 : this.spentUsd;
        this.spentUsd = total;
        return total - previous;
    }
}
