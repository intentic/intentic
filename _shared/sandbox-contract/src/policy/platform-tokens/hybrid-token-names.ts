// The platform's version-2 token names and their signature domains (hybrid-token.ts says what they are), in a module of
// their own so the announce's schema (api-contract) can name them without pulling node:crypto or the suites into a
// browser bundle.

// The domain each version-2 token is signed under, by its prefix.
export const HYBRID_TOKEN_DOMAINS = {
    pa2: "platform-identity-assertion",
    sp2: "sandbox-pass",
    ig2: "ingress-grant",
    ot2: "owner-ticket",
    at2: "adoption-ticket",
} as const;
export type HybridTokenPrefix = keyof typeof HYBRID_TOKEN_DOMAINS;

// The version-2 tokens a daemon can verify, as its announce names them (api-contract `AnnounceBodySchema.tokens`).
export const DAEMON_HYBRID_TOKENS = ["pa2", "sp2", "ot2"] as const satisfies readonly HybridTokenPrefix[];
export type DaemonHybridToken = (typeof DAEMON_HYBRID_TOKENS)[number];
