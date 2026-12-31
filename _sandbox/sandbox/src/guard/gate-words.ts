// The policy gate's names and its no, as a runtime's hook reads them (policy-gate-server.ts). Apart from the gate, so that
// the program which answers for the daemon while there is none (agent/run/held/relay) says them without loading it.

export const GATE_SERVER = "gate";
export const PRE_TOOL_USE = "pre_tool_use";

/** A PreToolUse hook's no: the call does not run, and the model reads why. */
export const refusal = (reason: string) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }) as const;
