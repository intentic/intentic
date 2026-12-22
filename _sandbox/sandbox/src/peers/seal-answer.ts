import type { PeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { toolProvenance } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { sealResult } from "../guard/outside-results.js";

/**
 * What one of the owner's phones or browsers answered a `tools/call` with, sealed as outside content unless the
 * contract's row for that tool says the answer is the app's own voice. Fail-closed: a tool with no row is sealed.
 * `noun` names the peer in the envelope's source ("phone:pixel").
 */
export const sealAnswer =
    (kind: PeerKind, noun: string) =>
    (id: string, tool: string, answer: unknown): unknown => {
        const { result } = answer as { result?: unknown };
        return result === undefined || toolProvenance(kind, tool) === "control"
            ? answer
            : Object.assign({}, answer, { result: sealResult(`mcp__${noun}__${tool}`, result, `${noun}:${id}`) });
    };
