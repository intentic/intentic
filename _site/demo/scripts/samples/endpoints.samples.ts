import type { GroupSamples } from "./context.ts";

export const endpointsSamples: GroupSamples<`endpoints`> = () => ({
    trial: undefined,
    localModelFit: undefined,
    localModelPrefetch: { action: `start` },
    localModelDelete: { model: `unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q4_K_M.gguf` },
    hostServers: undefined,
    // The laptop's Ollama, under the id its Use it press files it as: a copy of one of its two models at 64k.
    largerWindow: { id: `ollama`, model: `llama3.2:latest`, tokens: 65_536 },
    // The whole recording's office GPU box (daemon/capabilities.ts).
    models: { id: `office-gpu` },
    // A server of the shop's own, whose vendor tells nothing of its credit.
    balance: { id: `office-gpu` },
    toolCalls: { id: `office-gpu` },
    testToolCalls: { id: `office-gpu`, model: `qwen3-coder-480b` },
});
