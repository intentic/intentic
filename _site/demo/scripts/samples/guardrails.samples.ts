import type { GroupSamples } from "./context.ts";

// Secure and back is two posture writes; each override is set, then cleared, on a use case and an item that take it.
export const guardrailsSamples: GroupSamples<`guardrails`> = () => ({
    get: undefined,
    setPosture: { posture: `secure` },
    setPaymentCap: { paymentCapUsd: `25` },
    setPaymentConversationCap: { paymentConversationCapUsd: `3` },
    setUseCase: { useCase: `sandbox.restart`, rule: `ask` },
    clearUseCase: { useCase: `sandbox.restart` },
    setItem: { useCase: `secrets.newHost`, item: `SESSION_SECRET`, rule: `never` },
    clearItem: { useCase: `secrets.newHost`, item: `SESSION_SECRET` },
});
