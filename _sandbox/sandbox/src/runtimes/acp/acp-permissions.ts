import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import { CANCELLED, personAnswer, pickOption, selectedOption } from "@intentic/acp-events/answers";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type Approval, type CallAsk, EACH_CALL } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { workspacePath } from "../../sessions/vocabulary/tool-calls.js";
import { answerVendorAsk, askCwdOf, askProgramOf, type VendorAnswer, VendorToolInputSchema } from "../decorators/vendor-ask.js";

// Daemon's answer to ACP session/request_permission. Plan phase rejects mutating tool kinds (best-effort); the safety
// policy runs the same triage/judge/hard rule as the Claude Code hook, through the answer every vendor ask shares
// (decorators/vendor-ask.ts). Past the rulebook, a turn in `default` mode puts the call to a person (`approve`,
// agent/person/person.ts); every other posture allows, the container being the boundary. A refusal carries no reason; the
// card shows the user why, the agent only sees rejected.

export type PermissionPhase = "execute" | "plan";

const MUTATING = new Set(["edit", "delete", "move", "execute"]);

// The text the rulebook reads from a call: the command its rawInput names, or its title when it names none. rawInput's
// shape is the agent's own.
const permissionProgram = (request: RequestPermissionRequest): string | undefined =>
    askProgramOf(VendorToolInputSchema.parse(request.toolCall.rawInput), request.toolCall.title);

// The command a call's rawInput names, with no stand-in: what a later terminal/create for the same call would run.
export const permissionCommand = (request: RequestPermissionRequest): string | undefined => askProgramOf(VendorToolInputSchema.parse(request.toolCall.rawInput));

/**
 * One call as its card shows it: the agent's own title for it, the command or file it concerns, and "don't ask again" only
 * where the agent offered an always to remember. The answer is one of the agent's own options, which carries no words.
 */
export const callAskOf = (request: RequestPermissionRequest, cwd: string): CallAsk => {
    const toolName = request.toolCall.title ?? request.toolCall.kind ?? "tool";
    const program = permissionProgram(request);
    const location = request.toolCall.locations?.[0]?.path;
    return {
        toolName,
        reason: EACH_CALL,
        description: program === toolName ? undefined : program,
        path: location === undefined ? undefined : workspacePath(location, cwd),
        once: !request.options.some((option) => option.kind === "allow_always"),
        wordless: true,
    };
};

// The rulebook's answer to one call. No cwd to read the input against: the gate already carries the turn's.
const ruled = (request: RequestPermissionRequest, canRefuse: boolean, gate: CommandGuard | undefined, push: (event: AgentEvent) => void): Promise<VendorAnswer> => {
    const input = VendorToolInputSchema.parse(request.toolCall.rawInput);
    return answerVendorAsk(gate === undefined ? undefined : { gate, push }, {
        tool: request.toolCall.name ?? request.toolCall.kind ?? "tool",
        program: askProgramOf(input, request.toolCall.title),
        cwd: askCwdOf(input),
        canRefuse,
    });
};

// The rulebook's answer as one of the options the agent offered, for a call no person is asked about. The standing
// "always" is given only while no rule is watching and no person is (`lasting`): otherwise the agent must keep asking.
const ruledOption = (request: RequestPermissionRequest, allow: boolean, lasting: boolean, rejection: PermissionOption | undefined): RequestPermissionResponse => {
    const allowance = allow ? pickOption(request.options, lasting ? ["allow_always", "allow_once"] : ["allow_once"]) : undefined;
    if (allowance !== undefined) {
        return selectedOption(allowance);
    }
    // A refusal, or no one-time yes on offer while the rulebook enforces: an "always" would let the agent run later
    // commands without asking, past the rulebook. Without a no on offer the rulebook was never consulted and cannot
    // hold this agent's calls anyway, and cancelling would end the whole turn.
    if (!lasting && rejection !== undefined) {
        return selectedOption(rejection);
    }
    const first = request.options[0];
    return first !== undefined ? selectedOption(first) : CANCELLED;
};

export const decidePermission = async (
    request: RequestPermissionRequest,
    phase: PermissionPhase,
    aborted: boolean,
    gate?: CommandGuard,
    // Permission arrives via the connection's callback, not the turn generator; frames push into the turn's queue.
    push: (event: AgentEvent) => void = () => {},
    // Present on a turn in `default` mode: the call goes to a person once the rulebook has let it through.
    approve?: (request: RequestPermissionRequest) => Promise<Approval>,
): Promise<RequestPermissionResponse> => {
    if (aborted) {
        return CANCELLED;
    }
    const rejection = pickOption(request.options, ["reject_once", "reject_always"]);
    // With no rejection offered, allowing beats cancelling the whole planning turn; the preamble still holds.
    if (rejection !== undefined && phase === "plan" && typeof request.toolCall.kind === "string" && MUTATING.has(request.toolCall.kind)) {
        return selectedOption(rejection);
    }
    const answer = await ruled(request, rejection !== undefined, gate, push);
    if (answer.allow && approve !== undefined && !answer.asked) {
        const said = await approve(request);
        return personAnswer(request, said.allow ? (said.always ? "always" : "once") : "deny");
    }
    return ruledOption(request, answer.allow, answer.allow && answer.lasting && approve === undefined, rejection);
};
