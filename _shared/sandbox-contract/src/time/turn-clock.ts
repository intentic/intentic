import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TimedCall } from "./turn-time.js";

/* WHEN EACH OF THE TURN'S OWN CALLS RAN, read off its frames as they arrive, for the turn's time split
   (@intentic/sandbox-contract/time/turn-time): a call starts when its card is first seen and ends when its result is,
   the same moments the transcript stamps on its cards (transcript-fold.ts). A subagent's calls run inside the call that
   started it, so only the turn's own agent's are kept. The provider's backoff is the delay each retry frame announces. */

export interface TurnClockReading {
    readonly calls: readonly TimedCall[];
    readonly providerWaitMs: number;
}

export interface TurnClock {
    readonly note: (event: AgentEvent) => void;
    readonly reading: () => TurnClockReading;
}

const ENDED: ReadonlySet<string> = new Set(["completed", "failed", "interrupted"]);

interface OpenCall {
    readonly name: string;
    readonly category: string;
    readonly target: string | undefined;
    readonly startedAt: number;
    endedAt: number | undefined;
}

export const createTurnClock = (now: () => number = Date.now): TurnClock => {
    const calls = new Map<string, OpenCall>();
    let providerWaitMs = 0;
    return {
        note: (event) => {
            if (event.kind === "tool_call" && event.parentToolUseId === undefined && !calls.has(event.id)) {
                const at = now();
                calls.set(event.id, {
                    name: event.name,
                    category: event.category,
                    target: event.target,
                    startedAt: at,
                    endedAt: event.status !== undefined && ENDED.has(event.status) ? at : undefined,
                });
                return;
            }
            if (event.kind === "tool_call_update" && event.status !== undefined && ENDED.has(event.status)) {
                const call = calls.get(event.id);
                if (call !== undefined && call.endedAt === undefined) {
                    call.endedAt = now();
                }
                return;
            }
            if (event.kind === "provider_retry" && event.nextAttemptAt !== undefined) {
                providerWaitMs += Math.max(0, event.nextAttemptAt - now());
            }
        },
        reading: () => ({ calls: [...calls.values()], providerWaitMs }),
    };
};
