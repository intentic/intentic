import type { CommandJudgeMode, ProjectInstallMode } from "@intentic/sandbox-contract/policy/safety-policy";
import type { GuardrailDecision, GuardrailRule } from "@intentic/sandbox-contract/schemas/guardrails";

// What a gate makes of a guardrail answer where its own vocabulary is older than the guardrails (docs/architecture/
// guardrails.md): the safety judge's mode, the project-install rule, and the words a log line or a card gives for where
// an answer came from. Settings.json's `commandJudge` and `projectInstalls` are no longer read for either: the workspace
// is agent-writable, and the guardrails are the owner's.

/** `sandbox.commands`: whether the safety judge reads a flagged command. The hard rule asks at either. Pure. */
export const judgeModeOf = (rule: GuardrailRule): CommandJudgeMode => (rule === "allow" ? "off" : "on");

/** `sandbox.installs`: whether an agent's own project install runs, asks first or is refused. Pure. */
export const installModeOf = (rule: GuardrailRule): ProjectInstallMode => (rule === "allow" ? "automatic" : rule === "never" ? "never" : "ask");

/**
 * Where an answer came from, as a clause a log line ends on: `as set for "rog" in the owner's guardrails`. `item` names
 * the one thing the owner set it for, where the gate has a name for it. Pure.
 */
export const guardrailSourceWords = (decision: GuardrailDecision, item?: string): string => {
    switch (decision.source) {
        case "item":
            return item === undefined ? "as set for this one in the owner's guardrails" : `as set for ${item} in the owner's guardrails`;
        case "useCase":
            return "as set for the whole use case in the owner's guardrails";
        case "posture":
            return "by the sandbox's guardrail posture";
        case "cap":
            return "since it is above the owner's payment cap";
        case "legacy":
            return "by a stricter rule in the workspace's settings";
        case "outside":
            return "since this turn took in outside content";
    }
};
