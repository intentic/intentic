import type { LoginStatus } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";

// How each sign-in attempt ended, by handshake: kept a while after the attempt closed, so a card still polling it reads
// how it ended rather than that it is gone. Bounded by time, since nothing else ever reads it.
const KEPT_MS = 15 * 60_000;

export const signInOutcomes = () => {
    const outcomes = new Map<string, { readonly status: LoginStatus; readonly at: number }>();
    return {
        settled: (handshake: string, status: LoginStatus): void => {
            const now = Date.now();
            for (const [id, outcome] of outcomes) {
                if (now - outcome.at > KEPT_MS) {
                    outcomes.delete(id);
                }
            }
            outcomes.set(handshake, { status, at: now });
        },
        of: (handshake: string): LoginStatus | undefined => outcomes.get(handshake)?.status,
    };
};
