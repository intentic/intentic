import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { errorMessage } from "@intentic/base/errors";
import type { CallAsk, Person } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { opt } from "../../opt.js";
import { answerVendorAsk } from "../decorators/vendor-ask.js";
import type { MuseHost } from "./muse-host.js";
import {
    AcceptedSchema,
    type MuseApprovalChoice,
    type MuseApprovalRequest,
    type MuseApprovalStage,
    type MuseQuestion,
    type MuseUserInputRequest,
    toolArgsOf,
} from "./muse-wire.js";

// How a Muse turn answers what its host asks while it runs: an approval for a call Muse would not run on its own, and a
// question for the person. Every session runs under approval mode `promptUnmatched`, so Muse raises an approval for every
// shell command off its own allow rules, and the owner's rulebook answers each one first:
// - ask: `default` mode. A command the gate lets through is put to the person (agent/person/person.ts), unless the gate's
//   own card already put it to them.
// - auto: every other mode. The gate's verdict is the answer.
// - plan: a planning phase, read-only: every approval is refused with a sentence telling the model to plan instead.
// Answers only ever pick a once-scoped choice, never a standing rule Muse would remember: a rule saved in Muse's own store
// would stop it asking, and the owner's rulebook would never see that command again.

type MusePosture = "ask" | "auto" | "plan";

export const musePosture = (mode: PermissionMode | undefined, planning: boolean): MusePosture => {
    if (planning) {
        return "plan";
    }
    return mode === "default" ? "ask" : "auto";
};

export interface MuseAsks {
    readonly host: Pick<MuseHost, "command">;
    readonly sessionId: string;
    readonly posture: MusePosture;
    readonly gate: CommandGuard;
    // Who answers the run's cards, one person for every phase of it.
    readonly person: Person;
    // Where the cards' frames go: the loop's own queue, so they reach the stream while the loop keeps reading.
    readonly push: (event: AgentEvent) => void;
    // The loop's watchdog hold: a card open on a person is not a silent turn.
    readonly hold: () => () => void;
    // Each approval's verdict, so a later stage of the same compound command is answered the same way.
    readonly verdicts: Map<string, Verdict>;
    // The stages answered so far (stageOf), kept for an agent that outlives the daemon: Muse names the last stage of an
    // approval once more as it settles, and answered twice that one says it already was, which would be a notice of nothing.
    readonly decided?: Set<string> | undefined;
}

export type Verdict = { readonly allow: true } | { readonly allow: false; readonly reason: string };

/** One stage of one approval, as a key. */
export const stageOf = ({ approvalId, sourceIndex }: MuseApprovalStage["currentRequirementId"]): string => `${approvalId} ${String(sourceIndex)}`;

export const PLANNING_REFUSAL =
    "This turn is planning, and planning is read-only: nothing that changes the workspace runs now.";

// The once-scoped choice that matches the verdict: an allow is the approval Muse names `approved` once; a refusal is its
// `denied` where offered, else the abort that rejects just this call (the turn carries on, told why).
const choiceFor = (choices: readonly MuseApprovalChoice[], verdict: Verdict): MuseApprovalChoice | undefined =>
    verdict.allow
        ? choices.find((choice) => choice.decision === "approved" && choice.scope === "once")
        : (choices.find((choice) => choice.decision === "denied") ?? choices.find((choice) => choice.decision === "abort"));

const decide = async (asks: MuseAsks, approval: MuseApprovalStage, verdict: Verdict): Promise<void> => {
    const choice = choiceFor(approval.availableChoices, verdict);
    if (choice === undefined) {
        // Nothing offered says what the verdict means: leave it unanswered rather than pick a rule Muse would keep.
        return;
    }
    asks.decided?.add(stageOf(approval.currentRequirementId));
    await asks.host.command(
        "approval/decide",
        {
            sessionId: asks.sessionId,
            approvalId: approval.approvalId,
            choiceId: choice.choiceId,
            requirementId: { ...approval.currentRequirementId },
            ...opt("feedback", !verdict.allow && choice.acceptsFeedback === true ? verdict.reason : undefined),
        },
        AcceptedSchema,
    );
};

// What the person is asked about a call Muse raised that is not a shell command (a write outside the workspace, a new
// network target): named by Muse's own subject.
const callAskOf = (request: MuseApprovalRequest): CallAsk => {
    // Whether the no Muse offered takes a sentence with it.
    const wordless = choiceFor(request.availableChoices, { allow: false, reason: "" })?.acceptsFeedback !== true;
    if (request.subject.command !== undefined) {
        return { toolName: "Bash", displayName: "Run command", title: "Run this command?", program: { text: request.subject.command, language: "bash" }, wordless };
    }
    const what = request.subject.path ?? request.subject.host ?? request.subject.target;
    return {
        toolName: request.toolName,
        displayName: request.toolName,
        title: what === undefined ? `Let Muse Code use ${request.toolName}?` : `Let Muse Code use ${request.toolName} on ${what}?`,
        path: request.subject.path,
        wordless,
    };
};

const verdictOf = async (asks: MuseAsks, request: MuseApprovalRequest): Promise<Verdict> => {
    if (asks.posture === "plan") {
        return { allow: false, reason: PLANNING_REFUSAL };
    }
    const program = request.subject.command;
    const cwd = program === undefined ? undefined : (toolArgsOf(request.rawArgs).workdir ?? request.subject.workspaceRoot);
    const judged = await answerVendorAsk(asks, { tool: "Bash", program, cwd, canRefuse: true });
    return judged.allow && asks.posture === "ask" && !judged.asked ? asks.person.approve(callAskOf(request), asks) : judged;
};

/** Answers one approval Muse raised; a failure to answer is said in the stream and leaves Muse's own default-deny. */
export const answerApproval = async (asks: MuseAsks, request: MuseApprovalRequest): Promise<void> => {
    try {
        const verdict = await verdictOf(asks, request);
        asks.verdicts.set(request.approvalId, verdict);
        await decide(asks, request, verdict);
    } catch (error) {
        asks.push({ kind: "error", message: `Muse Code's approval for ${request.toolName} could not be answered: ${errorMessage(error)}` });
    }
};

/** A later stage of an approval already judged (a compound command's next program), answered as the first one was. */
export const answerApprovalStage = async (asks: MuseAsks, update: MuseApprovalStage): Promise<void> => {
    const verdict = asks.verdicts.get(update.approvalId);
    if (verdict === undefined || asks.decided?.has(stageOf(update.currentRequirementId)) === true) {
        return;
    }
    try {
        await decide(asks, update, verdict);
    } catch (error) {
        // A stage already decided answers `approvalAlreadyResolved` or a stale requirement: nothing is waiting on it.
        asks.push({ kind: "error", code: "codex-advisory", message: `Muse Code's approval stage could not be answered: ${errorMessage(error)}` });
    }
};

const askQuestion = (question: MuseQuestion): AskQuestion => ({
    question: question.question,
    header: question.header,
    multiSelect: question.selection.mode === "multiple",
    options: question.options.map((option) => ({ label: option.label, description: option.description ?? "" })),
});

// Free text Muse accepts per answer.
const FREE_TEXT_CHARS = 500;

// One answer in the shape Muse validates: a picked label where the person picked one Muse offered, else their words.
const answerOf = (question: MuseQuestion, picked: readonly string[]) => {
    const labels = new Set(question.options.map((option) => option.label));
    const offered = picked.filter((label) => labels.has(label));
    if (question.selection.mode === "single" && offered.length === 1 && picked.length === 1) {
        return { questionId: question.id, selectedLabel: offered[0] ?? "" };
    }
    if (question.selection.mode === "multiple" && offered.length === picked.length && offered.length > 0) {
        return { questionId: question.id, selectedLabels: offered };
    }
    return { questionId: question.id, freeText: picked.join("; ").slice(0, FREE_TEXT_CHARS) };
};

const QUESTIONS_DISMISSED = "The user dismissed the questions without answering.";

/** The question card the `ask` tool raises, answered back to Muse; a dismissal declines the prompt. */
export const answerQuestions = async (asks: Omit<MuseAsks, "posture" | "gate" | "verdicts" | "decided">, request: MuseUserInputRequest): Promise<void> => {
    const reply = await asks.person.ask({ questions: request.questions.map(askQuestion) }, asks);
    try {
        const answers = reply.cancelled === true ? undefined : reply.answers;
        if (answers === undefined) {
            await asks.host.command("userInput/cancel", { sessionId: asks.sessionId, userInputId: request.userInputId, reason: QUESTIONS_DISMISSED }, AcceptedSchema);
            return;
        }
        await asks.host.command(
            "userInput/answer",
            { sessionId: asks.sessionId, userInputId: request.userInputId, answers: request.questions.map((question) => answerOf(question, answers[question.question] ?? [])) },
            AcceptedSchema,
        );
    } catch (error) {
        asks.push({ kind: "error", message: `Muse Code's question could not be answered: ${errorMessage(error)}` });
    }
};
