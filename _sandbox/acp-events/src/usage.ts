import type { PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";

/* WHAT AN ACP TURN COST, WHERE THE AGENT SAYS.

   An agent may put token usage on its prompt response: the session's running totals, as the protocol described them
   until its SDK 2.x moved usage to session updates and dropped the field, though some agents count the one turn. The
   SDK hands a response over as the agent sent it, so the field is typed here. What this turn added is read as the difference from the last
   reading on the same session of the same process, and a reading smaller than that one is taken as a turn's own count.
   An agent that reports nothing is recorded as reporting nothing, never as a turn that cost zero. 2026-10-25: every
   ACP turn was recorded at zero tokens (Devin's 28 among them), the usage on its response never read. */

interface ReportedUsage {
    readonly totalTokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedReadTokens?: number | null;
    readonly cachedWriteTokens?: number | null;
}

export type AnsweredPrompt = PromptResponse & { readonly usage?: ReportedUsage | null };

interface Totals {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
}

// The last totals each session reported, per process that served it: a process's sessions end with it. The process is
// whatever object its caller holds for it (the daemon's pooled connection, a computer's harness process).
const seen = new WeakMap<WeakKey, Map<string, Totals>>();

const grew = (now: Totals, last: Totals): boolean =>
    now.input >= last.input && now.output >= last.output && now.cacheRead >= last.cacheRead && now.cacheWrite >= last.cacheWrite;

/** This turn's usage frame from the prompt response `process` gave for `session`, or undefined where it reported none. */
export const promptUsage = (process: WeakKey, session: string, response: AnsweredPrompt | undefined): AgentEvent | undefined => {
    const usage = response?.usage;
    if (usage === undefined || usage === null) {
        return undefined;
    }
    const now: Totals = {
        input: usage.inputTokens,
        output: usage.outputTokens,
        cacheRead: usage.cachedReadTokens ?? 0,
        cacheWrite: usage.cachedWriteTokens ?? 0,
    };
    const sessions = seen.get(process) ?? new Map<string, Totals>();
    seen.set(process, sessions);
    const last = sessions.get(session);
    sessions.set(session, now);
    const turn =
        last === undefined || !grew(now, last)
            ? now
            : { input: now.input - last.input, output: now.output - last.output, cacheRead: now.cacheRead - last.cacheRead, cacheWrite: now.cacheWrite - last.cacheWrite };
    return { kind: "usage", inputTokens: turn.input, outputTokens: turn.output, cacheReadTokens: turn.cacheRead, cacheCreationTokens: turn.cacheWrite };
};
