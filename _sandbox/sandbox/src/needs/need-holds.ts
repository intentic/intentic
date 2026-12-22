import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { Met } from "./need-kinds.js";

/** A need as it stands when a call stops holding for it, with what a met one's answer said the agent can do with it. */
export interface Held {
    readonly need: Need;
    readonly met?: Met | undefined;
}

export interface NeedHolds {
    // Holds a call up to `ms`, and no longer than `signal`, for the need to settle. A hold that ran out, or a call that went
    // away, leaves the need up and answers it as open.
    readonly hold: (need: Need, ms: number, signal: AbortSignal | undefined) => Promise<Held>;
    // Hands a settled need to every call holding for it, and tells nobody else; answers whether any was.
    readonly settled: (need: Need, met: Met | undefined) => boolean;
}

/** The calls holding for their need's answer, by need id. */
export const needHolds = (): NeedHolds => {
    const holding = new Map<string, Set<(held: Held) => void>>();
    return {
        hold: (need, ms, signal) =>
            ms <= 0 || signal?.aborted === true
                ? Promise.resolve({ need })
                : new Promise((resolve) => {
                      const waiters = holding.get(need.id) ?? new Set<(held: Held) => void>();
                      holding.set(need.id, waiters);
                      const done = (held: Held): void => {
                          clearTimeout(timer);
                          signal?.removeEventListener("abort", letGo);
                          waiters.delete(done);
                          resolve(held);
                      };
                      const letGo = (): void => done({ need });
                      const timer = setTimeout(letGo, ms);
                      signal?.addEventListener("abort", letGo, { once: true });
                      waiters.add(done);
                  }),
        settled: (need, met) => {
            const waiters = [...(holding.get(need.id) ?? [])];
            holding.delete(need.id);
            for (const waiter of waiters) {
                waiter({ need, met });
            }
            return waiters.length > 0;
        },
    };
};
