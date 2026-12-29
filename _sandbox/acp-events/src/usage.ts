import type { PromptResponse, SessionUpdate, Usage } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { opt } from "./opt.js";

/* WHAT AN ACP TURN COST, WHERE THE AGENT SAYS.

   Agents say it in one of four places, three of them by the age of the protocol they speak, and a turn is read from the
   first that said anything (agentclientprotocol.com/rfds/token-usage, 2026-12-14):
   - `token_usage` updates, one per model call, sent only to a client that advertises `session.tokenUsage`. Their sum.
   - A message of the agent's own as a prompt ends (Grok Build's `turn_completed`), which its dialect reads (dialects/).
   - `usage` on the prompt response, where the protocol had it before. Claude Code's and Codex's adapters send it only
     until a client advertises the above. The protocol called it the session's running totals, though some agents count
     the one turn: what this turn added is the difference from the last reading on the same session of the same process,
     and a reading smaller than that one is taken as a turn's own count.
   - `cumulativeUsage` on `usage_update`, the session's running total, for an agent that says nothing finer. What it grew
     by. The protocol advises against reading a turn off it because it also counts subagents and work between turns;
     those are the account's spend too, and the only other reading of such an agent is that it used nothing.

   Of the four only the second names a price for what it counts, and it is the turn's whichever of them gave the tokens. A
   turn with no price is unpriced, never free.

   What a session used between turns goes on its next turn's frame: no turn's own, but paid for. An agent that reports
   nothing is recorded as reporting nothing, never as a turn that cost zero. 2026-10-25: every ACP turn was recorded at
   zero tokens (Devin's 28 among them), the usage on its response never read. */

// The field the SDK 2.x dropped. It hands a response over as the agent sent it, so it is typed here.
interface ReportedUsage {
    readonly totalTokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedReadTokens?: number | null;
    readonly cachedWriteTokens?: number | null;
}

export type AnsweredPrompt = PromptResponse & { readonly usage?: ReportedUsage | null };

/** What one prompt used, and what it cost where the agent knows the whole of that. */
export type PromptUsage = Usage & { readonly costUsd?: number };

// Counted apart, as a usage frame has them: `input` is what the cache neither served nor stored.
interface Totals {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
}

const ZERO: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const each = (a: Totals, b: Totals, of: (a: number, b: number) => number): Totals => ({
    input: of(a.input, b.input),
    output: of(a.output, b.output),
    cacheRead: of(a.cacheRead, b.cacheRead),
    cacheWrite: of(a.cacheWrite, b.cacheWrite),
});
const plus = (a: Totals | undefined, b: Totals): Totals => (a === undefined ? b : each(a, b, (x, y) => x + y));

// What a running total added since `last`; one below it started over, so all of it is new.
const since = (last: Totals | undefined, now: Totals): Totals => {
    const added = last === undefined ? now : each(now, last, (x, y) => x - y);
    return Object.values(added).some((tokens) => tokens < 0) ? now : added;
};

const answeredTotals = (usage: ReportedUsage): Totals => ({
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cachedReadTokens ?? 0,
    cacheWrite: usage.cachedWriteTokens ?? 0,
});

// The protocol's `Usage`, whose input includes what the cache served and stored. Only its total is required: a side it
// leaves out is the rest of that total, and a total with neither side is read as input, which nearly all of one is.
const usageTotals = (usage: Usage): Totals => {
    const cacheRead = usage.cachedReadTokens ?? 0;
    const cacheWrite = usage.cachedWriteTokens ?? 0;
    const output = usage.outputTokens ?? usage.totalTokens - (usage.inputTokens ?? usage.totalTokens);
    const input = usage.inputTokens ?? usage.totalTokens - output;
    return { input: Math.max(0, input - cacheRead - cacheWrite), output: Math.max(0, output), cacheRead, cacheWrite };
};

interface SessionUsage {
    // Its model calls' usage since the last frame.
    calls: Totals | undefined;
    // Its prompts' usage since the last frame, as the agent's own messages say it, and their cost while every one of them
    // named its own: a sum with one missing would read as the whole price.
    prompts: { readonly totals: Totals; readonly costUsd: number | undefined } | undefined;
    // Its running total as last reported, and what that grew by since the last frame. Undefined until there is a reading
    // to count from.
    total: Totals | undefined;
    grown: Totals | undefined;
    // The usage its last prompt response carried.
    answered: Totals | undefined;
    // It has said what a call or a turn used, so its running total only repeats that and is not read.
    finer: boolean;
}

/** What one agent process has said its sessions used, kept for as long as the process. */
export interface UsageLedger {
    /**
     * A session this process now serves, once the agent has answered the request that opened it. A `restored` one's
     * running total carries on from before this process, so it counts from the first reading rather than from nothing.
     */
    readonly opened: (session: string, how: "new" | "restored") => void;
    /**
     * Every `session/update`, as it arrives and whether or not a turn is running. `child` marks one of a subagent's own
     * session, heard for the session that spawned it, whose running total already includes it.
     */
    readonly heard: (session: string, update: SessionUpdate, child?: boolean) => void;
    /** What one whole prompt used, said in a message of the agent's own (dialects/dialect.ts `DialectFrames.used`). */
    readonly reported: (session: string, usage: PromptUsage) => void;
    /** The session's usage frame since the last one, as its turn ends however it does; undefined where it reported none. */
    readonly taken: (session: string, response: AnsweredPrompt | undefined) => AgentEvent | undefined;
    readonly forget: (session: string) => void;
}

export const usageLedger = (): UsageLedger => {
    const sessions = new Map<string, SessionUsage>();
    const of = (session: string): SessionUsage => {
        const kept = sessions.get(session) ?? { calls: undefined, prompts: undefined, total: undefined, grown: undefined, answered: undefined, finer: false };
        sessions.set(session, kept);
        return kept;
    };
    return {
        opened: (session, how) => {
            const held = of(session);
            if (how === "new") {
                held.total ??= ZERO;
            } else {
                // What a reopening replayed was used, and recorded, before it.
                held.calls = undefined;
                held.prompts = undefined;
                held.grown = undefined;
            }
        },
        heard: (session, update, child = false) => {
            if (update.sessionUpdate === "token_usage") {
                const held = of(session);
                held.finer = true;
                held.calls = plus(held.calls, usageTotals(update.usage));
                return;
            }
            // An update without the field leaves the total as it was; null takes it back.
            if (update.sessionUpdate !== "usage_update" || update.cumulativeUsage === undefined || child) {
                return;
            }
            const held = of(session);
            const now = update.cumulativeUsage === null ? undefined : usageTotals(update.cumulativeUsage);
            const added = held.total === undefined || now === undefined ? ZERO : since(held.total, now);
            held.total = now;
            if (Object.values(added).some((tokens) => tokens > 0)) {
                held.grown = plus(held.grown, added);
            }
        },
        reported: (session, usage) => {
            const held = of(session);
            held.finer = true;
            const before = held.prompts ?? { totals: ZERO, costUsd: 0 };
            held.prompts = {
                totals: plus(before.totals, usageTotals(usage)),
                costUsd: before.costUsd === undefined || usage.costUsd === undefined ? undefined : before.costUsd + usage.costUsd,
            };
        },
        taken: (session, response) => {
            const held = of(session);
            const { calls, prompts, grown } = held;
            held.calls = undefined;
            held.prompts = undefined;
            held.grown = undefined;
            let answered: Totals | undefined;
            if (response?.usage != null) {
                const now = answeredTotals(response.usage);
                answered = since(held.answered, now);
                held.answered = now;
                held.finer = true;
            }
            const used = calls ?? prompts?.totals ?? answered ?? (held.finer ? undefined : grown);
            return used === undefined
                ? undefined
                : {
                      kind: "usage",
                      ...opt("costUsd", prompts?.costUsd),
                      inputTokens: used.input,
                      outputTokens: used.output,
                      cacheReadTokens: used.cacheRead,
                      cacheCreationTokens: used.cacheWrite,
                  };
        },
        forget: (session) => {
            sessions.delete(session);
        },
    };
};
