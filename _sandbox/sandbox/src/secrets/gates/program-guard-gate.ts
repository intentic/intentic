import type { AskDeps } from "../../guard/ask-person.js";
import type { ProgramGuard } from "../guards/program-guards.js";
import { askToLoosen, type WidenVerdict } from "./loosen-guard.js";
import { both, either } from "./send-words.js";

// The one change to a secret's program guard (program-guards.ts) the agent cannot make alone: letting it be typed into
// one more program or phone app unasked, or into a field the program does not mark as a password field. Asked of the
// owner as the host guard's own widening is (loosen-guard.ts).

export interface ProgramWidenRequest {
    readonly subject: string;
    readonly from: ProgramGuard;
    readonly to: ProgramGuard;
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export interface ProgramGuardGate {
    readonly widen: (request: ProgramWidenRequest) => Promise<WidenVerdict>;
}

// What the change adds, in words: the programs and apps new to the list, and a field rule turned loose.
const additions = (request: ProgramWidenRequest): readonly string[] => {
    const programs = request.to.programs.filter((program) => !request.from.programs.some((held) => held.toLowerCase() === program.toLowerCase()));
    const packages = request.to.packages.filter((pkg) => !request.from.packages.includes(pkg));
    return [...programs, ...packages.map((pkg) => `the ${pkg} app`)];
};

const titleOf = (request: ProgramWidenRequest): string => {
    const added = additions(request);
    const into = added.length === 0 ? "" : ` into ${both(added)}`;
    const field = request.to.anyField && !request.from.anyField ? `${added.length === 0 ? "" : ", and"} into fields not marked as password fields` : "";
    return `Let the agent type ${request.subject}${into}${field} without asking?`;
};

const standing = (request: ProgramWidenRequest): string => {
    const list = [...request.from.programs, ...request.from.packages.map((pkg) => `the ${pkg} app`)];
    const goes = list.length === 0 ? `${request.subject} is typed into no window unasked now.` : `${request.subject} is typed unasked only into ${either(list)} now.`;
    return `${goes} Typing it anywhere else asks the person at that computer first, every time.`;
};

export const createProgramGuardGate = (deps: AskDeps): ProgramGuardGate => ({
    widen: (request) =>
        askToLoosen(deps, {
            gate: "program-guard",
            toolName: "secrets.programs",
            entry: "program",
            subject: request.subject,
            to: request.to,
            title: titleOf(request),
            standing: standing(request),
            conversationId: request.conversationId,
            signal: request.signal,
        }),
});
