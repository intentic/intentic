import { resolve } from "node:path";
import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import { oneLine } from "@intentic/base/one-line";
import { CANCELLED, personAnswer, pickOption, selectedOption } from "@intentic/acp-events/answers";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type Approval, type CallAsk, EACH_CALL, type LastingYes } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { workspacePath } from "../../sessions/vocabulary/tool-calls.js";
import { answerVendorAsk, askCwdOf, askProgramOf, type VendorAnswer, VendorToolInputSchema } from "../decorators/vendor-ask.js";

// Daemon's answer to ACP session/request_permission. Plan phase rejects mutating tool kinds (best-effort); the safety
// policy runs the same triage/judge/hard rule as the Claude Code hook, through the answer every vendor ask shares
// (decorators/vendor-ask.ts). Past the rulebook, a turn in `default` mode puts the call to a person (`approve`,
// agent/person/person.ts); every other posture allows, the container being the boundary. A refusal carries no reason; the
// card shows the user why, the agent only sees rejected.
//
// An enforcing rulebook reads only the calls the agent asks about, so while one is on no answer here is the agent's own
// always, a person's "don't ask again" included: that is kept among the conversation's grants (`lastingYes`), and every
// later call is still asked and still read. 2026-12-29: until then the person's reached the agent as its always, and what
// it ran after that no rule of the owner's saw.

export type PermissionPhase = "execute" | "plan";

const MUTATING = new Set(["edit", "delete", "move", "execute"]);

// The text the rulebook reads from a call: the command its rawInput names, or its title when it names none. rawInput's
// shape is the agent's own.
const permissionProgram = (request: RequestPermissionRequest): string | undefined =>
    askProgramOf(VendorToolInputSchema.parse(request.toolCall.rawInput), request.toolCall.title);

// The command a call's rawInput names, with no stand-in, and the folder it names: what a later terminal/create for the same
// call would run, and where.
export const permissionCommand = (request: RequestPermissionRequest): { readonly program: string; readonly folder: string | undefined } | undefined => {
    const input = VendorToolInputSchema.parse(request.toolCall.rawInput);
    const program = askProgramOf(input);
    return program === undefined ? undefined : { program, folder: askCwdOf(input) };
};

// A command line as the rulebook and the dedupe read it: spacing collapsed, so one call's two spellings match.
const normalizedProgram = (program: string): string => program.trim().replaceAll(/\s+/g, " ");

/** The commands a permission let through that the agent has not run yet. */
export interface AdmittedPrograms {
    readonly add: (program: string, folder: string | undefined) => void;
    // Whether this one was, which it is once for each time.
    readonly take: (program: string, folder: string | null | undefined) => boolean;
}

// The commands a permission let through this phase, each counted once: the agent asks about a call, then runs it through
// terminal/create, and the rulebook already answered the ask, so the create it announced is not asked about again. In the
// folder it was asked about alone, `cwd` where either names none: the answer was for that one.
export const admittedPrograms = (cwd: string): AdmittedPrograms => {
    const counts = new Map<string, number>();
    const keyOf = (program: string, folder: string | null | undefined): string => JSON.stringify([normalizedProgram(program), resolve(cwd, folder ?? "")]);
    return {
        add: (program: string, folder: string | undefined): void => {
            const key = keyOf(program, folder);
            counts.set(key, (counts.get(key) ?? 0) + 1);
        },
        take: (program: string, folder: string | null | undefined): boolean => {
            const key = keyOf(program, folder);
            const count = counts.get(key) ?? 0;
            if (count === 0) {
                return false;
            }
            if (count === 1) {
                counts.delete(key);
            } else {
                counts.set(key, count - 1);
            }
            return true;
        },
    };
};

// How much of a title the button repeats; the card shows all of it.
const LABEL_MAX = 80;

/**
 * What a person's "don't ask again" to one call covers while the rulebook enforces: that exact command in that folder, the
 * same tool on the same files, or, for a call that names neither, the same tool under the same title. Never the kind alone:
 * `execute` is every command there is. Undefined where nothing tells the call from the next of its kind, a command said
 * only as one word ("Bash") among them, so that one is allowed once.
 */
const lastingYes = ({ toolCall }: RequestPermissionRequest, cwd: string): LastingYes | undefined => {
    const input = VendorToolInputSchema.parse(toolCall.rawInput);
    const title = toolCall.title?.trim() ?? "";
    // As the rulebook reads it: the command its input names, else its title.
    const command = askProgramOf(input) ?? (toolCall.kind === "execute" && /\s/.test(title) ? title : undefined);
    if (command !== undefined) {
        const folder = resolve(cwd, askCwdOf(input) ?? "");
        return { key: `${JSON.stringify(command)} in ${folder}`, label: `this exact command in ${folder}` };
    }
    if (toolCall.kind === "execute") {
        return undefined;
    }
    const tool = toolCall.name ?? toolCall.kind ?? "tool";
    const files = (toolCall.locations ?? []).map((location) => location.path);
    if (files.length > 0) {
        return { key: `${tool} on ${files.join(", ")}`, label: `${tool} on ${files.map((file) => workspacePath(file, cwd) ?? file).join(", ")}` };
    }
    return title === "" ? undefined : { key: `${tool}: ${title}`, label: oneLine(title, LABEL_MAX) };
};

/**
 * One call as its card shows it: the agent's own title for it, the command or file it concerns, and "don't ask again" only
 * where the agent offered an always and something is there to remember: by the agent itself, or here while the rulebook
 * enforces. The answer is one of the agent's own options, which carries no words.
 */
export const callAskOf = (request: RequestPermissionRequest, { cwd, enforcing }: { readonly cwd: string; readonly enforcing: boolean }): CallAsk => {
    const toolName = request.toolCall.title ?? request.toolCall.kind ?? "tool";
    const program = permissionProgram(request);
    const location = request.toolCall.locations?.[0]?.path;
    const lasting = enforcing ? lastingYes(request, cwd) : undefined;
    return {
        toolName,
        reason: EACH_CALL,
        description: program === toolName ? undefined : program,
        path: location === undefined ? undefined : workspacePath(location, cwd),
        lasting,
        once: !request.options.some((option) => option.kind === "allow_always") || (enforcing && lasting === undefined),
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

// The rulebook's answer as one of the options the agent offered, and a person's yes under it. The standing "always" is given
// only while no rule is watching and no person is (`lasting`): otherwise the agent must keep asking.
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

// Whether the agent can be told yes this once. One that offers only its own always and a no is refused under an enforcing
// rulebook whatever a person says (`ruledOption`), so nobody is asked.
const takesOneYes = (request: RequestPermissionRequest, rejection: PermissionOption | undefined): boolean =>
    rejection === undefined || pickOption(request.options, ["allow_once"]) !== undefined;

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
    if (answer.allow && approve !== undefined && !answer.asked && (answer.lasting || takesOneYes(request, rejection))) {
        const said = await approve(request);
        if (!said.allow) {
            return personAnswer(request, "deny");
        }
        return answer.lasting ? personAnswer(request, said.always ? "always" : "once") : ruledOption(request, true, false, rejection);
    }
    return ruledOption(request, answer.allow, answer.allow && answer.lasting && approve === undefined, rejection);
};
