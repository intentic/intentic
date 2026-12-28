import { parseJsonWith } from "@intentic/base/json";
import {
    RUNNER_FLEET_SENDER_TURN_HEADER,
    RUNNER_SUBAGENTS_DOOR_HEADER,
    RunnerSubagentNoToolSchema,
    type RunnerSubagentResult,
    RunnerSubagentResultSchema,
    runnerSubagentsUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { z } from "zod";
import type { LiveTaint } from "../../guard/turn-taint.js";
import { opt } from "../../opt.js";
import type { RunnerIdentity } from "../runner-identity.js";
import { askParentDoor, type ParentDoorAnswer, senderTurnHeader } from "./parent-fleet.js";

/* A RUNNER'S TURN SUPERVISES ITS SUBAGENTS AT ITS PARENT (2026-11-23). A turn the parent placed here runs as a local turn,
   so its `subagents` server once acted on this runner's registry, and its shell's `agents spawn|wait|send|…` and `contacts
   task` did until 2026-12-28: a `spawn` filed the child here, placed it by this
   runner's fleet rules (it has no runners of its own), and nobody on the parent's board saw, supervised or landed it.
   The parent owns the conversation, so every move on children (spawn, wait, send, cancel, answer, merge, settle, delegate,
   providers and a fan-out's), and a spawned child's `result`, is run by the parent's door
   (runner-subagents.routes.ts) as that conversation's turn running there would run it, and its answer is relayed as it
   came. The background commands' moves (`keep`, `stop`) and
   a wait on a command or an in-process subagent stay here, where those run. A conversation the parent did not place here
   is this runner's own; a parent too old for the door leaves the tools here as before and the turn is told once; a
   parent out of reach is said as such, never answered from this runner's registry. This file is the call to the parent;
   which moves go over it is agent/subagents/waiting/parent-forward.ts. */

export type ParentSubagentAnswer =
    | { readonly kind: "answered"; readonly result: RunnerSubagentResult }
    // `no-door` is also a parent that does not run this tool for runners.
    | Exclude<ParentDoorAnswer, { readonly kind: "answered" }>
    // The calling turn gave up on it (stopped, or words were said into it).
    | { readonly kind: "aborted" };

export interface ParentSubagentCallOptions {
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
    // This call's id, kept across its retries, for a tool the parent answers once per call (call-receipts.ts).
    readonly callId?: string;
    // On a `send`, what the calling turn had taken in as this runner reads it: words to a conversation that is no child of
    // its are judged by it there (fleet-message.ts messageTaint).
    readonly senderTurn?: LiveTaint;
}

// The runner's id for one `spawn`, `send` or `cancel` call, kept across its retries, so the parent answers a retry with
// what the first call did rather than doing it again. Optional both ways: a parent that does not read it acts on every
// call as before, and a call without it is acted on as before. Both ends are this package, so it is named here.
export const RUNNER_SUBAGENT_CALL_HEADER = "x-intentic-call-id";

// A tool's arguments as the SDK handed them to its handler, already checked against the tool's own schema.
const ToolArgsSchema = z.looseObject({});
export type ToolArgs = Readonly<z.infer<typeof ToolArgsSchema>>;

/** One tool call asked of the parent for `conversationId`. */
export type ParentSubagentCall = (tool: string, args: ToolArgs, conversationId: string, options: ParentSubagentCallOptions) => Promise<ParentSubagentAnswer>;

export const parentSubagentCall =
    (identity: RunnerIdentity): ParentSubagentCall =>
    async (tool, args, conversationId, { timeoutMs, signal, callId, senderTurn }) => {
        const answer = await askParentDoor(identity, conversationId, {
            url: runnerSubagentsUrl(identity.parentUrl, tool),
            door: RUNNER_SUBAGENTS_DOOR_HEADER,
            timeoutMs,
            signal,
            body: JSON.stringify(args),
            headers: { "content-type": "application/json", ...opt(RUNNER_SUBAGENT_CALL_HEADER, callId), ...opt(RUNNER_FLEET_SENDER_TURN_HEADER, senderTurnHeader(senderTurn)) },
        });
        if (answer.kind !== "answered") {
            return answer.kind === "unreachable" && signal?.aborted === true ? { kind: "aborted" } : answer;
        }
        if (answer.status === 404 && parseJsonWith(answer.body, RunnerSubagentNoToolSchema) !== undefined) {
            return { kind: "no-door", status: answer.status };
        }
        const result = parseJsonWith(answer.body, RunnerSubagentResultSchema);
        return result === undefined ? { kind: "unreachable", message: `it answered ${answer.status} with no tool result` } : { kind: "answered", result };
    };
