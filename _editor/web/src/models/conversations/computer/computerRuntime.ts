import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { localFace } from "../../../app/environments/local";

// WHAT A HARNESS CAN DO WHEN IT RUNS ON THIS COMPUTER ITSELF (local/agents/, _devices/host-agents), where the contract's
// table speaks of the sandbox's own loop for that provider. Every harness there is driven the same way, over the Agent
// Client Protocol by the app's sidecar, so what differs from a sandbox is the same for all of them:
//
// - `steering`: a message sent while a turn runs is said into it only where the harness takes one over the protocol, by an
//   extension of its own (STEERS). For the rest it waits and goes out as the next turn, and the composer says so.
// - `permissions`: whether an agent asks is the sidecar's to hold for every harness, so all three postures are offered,
//   the asking one included, for a provider whose sandbox loop has only two. Without this a chat on such a provider would
//   clamp to the unattended posture (clampMode), which nothing here contains.
// - `fastMode`, `warm`: a sandbox's levers on the provider's API, which the reader's own harness does not hand over.

// The harnesses that take words into a running turn, in the versions the sidecar runs (_devices/host-agents harnesses.ts).
// What becomes of each message is the sidecar's answer either way; this is what the composer promises before the press.
const STEERS: ReadonlySet<AgentProvider> = new Set([`claude`]);

/** A sandbox loop's capabilities as that provider's harness has them on this computer. Pure. */
export const computerCapabilities = (provider: AgentProvider, sandbox: AgentCapabilities): AgentCapabilities => ({
    ...sandbox,
    steering: STEERS.has(provider),
    permissions: `modes`,
    fastMode: false,
    warm: false,
});

/** The capabilities a chat in this window plans against: the sandbox's, or in a desktop window on a folder, this computer's. */
export const capabilitiesHere = (provider: AgentProvider, sandbox: AgentCapabilities): AgentCapabilities =>
    localFace() === undefined ? sandbox : computerCapabilities(provider, sandbox);
