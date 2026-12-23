import { readFile } from "node:fs/promises";
import { errorMessage, isMissing } from "@intentic/base/errors";
import { fieldsValidator } from "@intentic/sandbox-contract/policy/output-fields";
import { type Loop, type LoopCheck, type LoopDocument, LoopDocumentSchema } from "@intentic/sandbox-contract/schemas/loops";
import { type DecisionAnswers, type DecisionQuestion, sureChoice, SURE_ENOUGH } from "../engines/decision.js";
import { type RoleAnswer, type RoleDecision, UnusableAnswerError } from "../engines/role-answer.js";
import { askRoleModel, roleModelIsSet } from "../agent/models/role-model.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import { AgentDomainRefusedError, type AgentExecutionContext, withAgentExecution } from "../workload/agent-execution.js";
import type { Services } from "../composition.js";
import { outputTail, runCheck as runCheckCommand, shellArgv } from "../workload/run-check.js";
import { verdictPathIn } from "./loop-brief.js";

// Checks completion after each iteration, not by asking the iteration itself: the output document first (cheap), then
// each check in order, short-circuiting on failure. A check that fails to run answers not-done rather than ending the
// loop; only the iteration/spend/stall ceilings do that.

// Same ceiling the automations guard uses: a check is meant to be cheap, not redo the iteration's own work.
const CHECK_TIMEOUT_MS = 60_000;
// Output a check may print per stream; past it the check reads as not done (exec's default maxBuffer, which it ran under).
const CHECK_CAPTURE_BYTES = 1024 * 1024;
// Bytes of a check's output kept on the row; enough for the failing assertion, not a full test log.
const DETAIL_TAIL = 500;
// How much of a round's closing report its judge reads, from the end.
const REPORT_MAX_CHARS = 8_000;

export interface StopVerdict {
    readonly done: boolean;
    // Iteration-row detail: the document's reason, a command's output tail, or the judge's ruling, whichever applies.
    readonly detail?: string;
    // Iteration's document, when valid; carried out already parsed rather than re-read by the caller.
    readonly document?: LoopDocument;
}

// Judge's reply as a verdict: must open with DONE or CONTINUE. Off-shape replies are stated as the ask's contract
// (role-answer.ts), not silently accepted, so the loop only acts on a verdict some model actually gave.
const JUDGE_ANSWER = {
    what: `a DONE or CONTINUE verdict`,
    read: (reply: string): StopVerdict => {
        const trimmed = reply.trim();
        return { done: /^done\b/iu.test(trimmed), detail: trimmed.slice(0, DETAIL_TAIL) };
    },
    unusable: ({ detail }: StopVerdict): string | undefined =>
        /^(?:done|continue)\b/iu.test(detail ?? ``) ? undefined : `did not open with DONE or CONTINUE`,
} satisfies RoleAnswer<StopVerdict>;

const FINISHED: DecisionQuestion = {
    instructions:
        "Has the agent finished the job? Say done only if the report shows the rubric is met now. Partial work, nearly finished work, and work whose verification is not described are continue.",
    options: {
        done: "The report shows the rubric is met now, with verification described",
        continue: "Something in the rubric is unmet, unverified or too vague to tell",
    },
};

// Why it is not finished, which the next round is told (loop-brief.ts previousNote), so an answer has to stand on its own.
// Two reasons, not more: a third ("too vague to tell") left the model unsure of all three (2026-12-23, d1 2B).
const WHY_NOT: Readonly<Record<string, { readonly meaning: string; readonly told: string }>> = {
    open: { meaning: "The report names something still left, failing or short of the target", told: "The report itself names something still open or short of the rubric." },
    unproven: { meaning: "The report claims the work is done without a check that proves it", told: "The report describes no check showing that the rubric is met." },
};
const WHY: DecisionQuestion = {
    instructions: "The job is not accepted as finished. Why?",
    options: Object.fromEntries(Object.entries(WHY_NOT).map(([name, { meaning }]) => [name, meaning])),
};

// Whether the loop goes on, as a decision model may rule it: only ever "not yet". Its "done" is not acted on, since a loop
// ended early leaves work undone that nobody looks at again, where one round too many costs one round; the setup's next
// model is asked to confirm it, which has to be one that writes text.
const continueOf = (answers: DecisionAnswers): StopVerdict => {
    if (sureChoice(answers, "finished") === "done") {
        throw new UnusableAnswerError("read the job as finished, which only a model that writes text may rule");
    }
    const why = answers["why"];
    const told = why === undefined || why.probability < SURE_ENOUGH ? undefined : WHY_NOT[why.choice]?.told;
    return { done: false, detail: `CONTINUE: ${told ?? "The report does not show that the rubric is met."}` };
};

export const judgeDecision = (goal: string, rubric: string, report: string): RoleDecision<StopVerdict> => ({
    request: {
        state: [`GOAL: ${goal}`, `RUBRIC: ${rubric}`, ``, `WHAT THE AGENT SAYS IT DID:`, report].join("\n"),
        questions: { finished: FINISHED, why: WHY },
    },
    read: continueOf,
});

// Absent, unparseable, or schema/field-invalid output all read as not-done, each in its own words. Field validation
// lets a downstream step trust its promised keys instead of failing one step later with no explanation.
const readDocument = async (services: Services, loop: Loop, iteration: number): Promise<StopVerdict> => {
    if (loop.output.kind === "none") {
        return { done: true };
    }
    const path = verdictPathIn(services.workspace.root, loop.conversationId, iteration);
    let text: string;
    try {
        text = await readFile(path, "utf8");
    } catch (error) {
        return {
            done: false,
            detail: isMissing(error)
                ? `No output file, the iteration ended without writing iteration-${iteration}.json.`
                : `The output file iteration-${iteration}.json could not be read: ${errorMessage(error)}.`,
        };
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        return { done: false, detail: `The output file iteration-${iteration}.json is not valid JSON: ${errorMessage(error)}.` };
    }
    const parsed = LoopDocumentSchema.safeParse(raw);
    if (!parsed.success) {
        return { done: false, detail: `Output file did not match the required shape: ${parsed.error.issues[0]?.message ?? "invalid"}.` };
    }
    const document = parsed.data;
    if (loop.output.kind === "json") {
        const fields = fieldsValidator(loop.output.fields).safeParse(document.data ?? {});
        if (!fields.success) {
            const issue = fields.error.issues[0];
            return { done: false, detail: `Output \`data.${issue?.path.join(".") ?? ""}\` is wrong: ${issue?.message ?? "invalid"}.` };
        }
    }
    // Still carried out even when done is false: an exhausted loop should show its last valid document, not a blank. A
    // count of zero is done whatever `done` says: the number is what the round was asked to keep, the flag its opinion.
    return { done: document.done || document.remaining === 0, detail: document.reason.slice(0, DETAIL_TAIL), document };
};

// Judge sees the goal, rubric, and closing report, never the diff (a real limit; a judge needing the tree is a
// `command` check instead). Reply is parsed by its first word; anything unrecognized falls through to not-done.
const askJudge = async (services: Services, execution: AgentExecutionContext, loop: Loop, rubric: string, report: string, signal: AbortSignal): Promise<StopVerdict> => {
    const evidence = report.slice(-REPORT_MAX_CHARS);
    const prompt = [
        `You are reviewing whether a coding agent has finished a job. You did none of this work and have no stake in it being done.`,
        ``,
        `THE GOAL:`,
        loop.goal,
        ``,
        `THE RUBRIC, the bar the goal has to clear:`,
        rubric,
        ``,
        `WHAT THE AGENT SAYS IT DID, in its own words:`,
        `---`,
        evidence,
        `---`,
        ``,
        `Answer with one word: DONE or CONTINUE, then one sentence of why.`,
        `Say DONE only if the report shows the rubric is met NOW. Partial work, work described as nearly finished, and work ` +
            `whose verification is not described are all CONTINUE. If the report is too vague to tell, that is CONTINUE.`,
    ].join(`\n`);
    const { value } = await askRoleModel(services, execution, `loop-verdict`, { prompt, answer: JUDGE_ANSWER, decision: judgeDecision(loop.goal, rubric, evidence) }, signal);
    return value;
};

// Runs in the conversation's own tree (an isolated loop's worktree), not the workspace root. Automations guard's runner
// with the sign flipped: zero means done here, not skip. Takes the abort signal so a stop doesn't leave it executing.
// `owner` is the loop's conversation, whose card the check counts on (run-check.ts `owner`).
const runCommand = async (command: string, cwd: string, signal: AbortSignal, owner: string): Promise<StopVerdict> => {
    // The platform's own shell (exec's), not a hardcoded sh, since the command is the user's own line for whatever
    // machine runs it.
    const ran = await runCheckCommand({
        argv: shellArgv(command, "platform"),
        cwd,
        timeoutMs: CHECK_TIMEOUT_MS,
        signal,
        workload: { class: "command" },
        kind: "loop-check",
        owner,
        captureBytes: CHECK_CAPTURE_BYTES,
        killOnOverflow: true,
    });
    const detail = outputTail(ran, DETAIL_TAIL);
    return { done: ran.exitCode === 0 && !ran.truncated, ...(detail !== "" ? { detail } : {}) };
};

const runCheck = async (
    services: Services,
    loop: Loop,
    check: LoopCheck,
    params: { readonly cwd: string; readonly report: string; readonly signal: AbortSignal },
): Promise<StopVerdict> => {
    if (check.kind === "command") {
        return runCommand(check.command, params.cwd, params.signal, loop.conversationId);
    }
    try {
        if (!(await roleModelIsSet(services, "loop-verdict"))) {
            throw new RoleModelUnsetError("loop-verdict");
        }
        // The iteration has ended; its execution lease cannot authorize this independent reading.
        return await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
            askJudge(services, execution, loop, check.rubric, params.report, params.signal),
        );
    } catch (error) {
        if (error instanceof AgentDomainRefusedError) { throw error; }
        // A judge that fails to run reports why, so the row doesn't read as a silent ruling of not-done.
        return { done: false, detail: `Judge did not run: ${error instanceof Error ? error.message : "unknown error"}` };
    }
};

// Evaluates completion for the iteration that just ended (`cwd` its tree, `report` its closing text, the judge's only
// evidence). The document survives a failed check, so a good report isn't dropped.
export const evaluateStop = async (
    services: Services,
    loop: Loop,
    params: { readonly iteration: number; readonly cwd: string; readonly report: string; readonly signal: AbortSignal },
): Promise<StopVerdict> => {
    const output = await readDocument(services, loop, params.iteration);
    if (!output.done) {
        return output;
    }
    const carried = output.document !== undefined ? { document: output.document } : {};
    for (const check of loop.checks) {
        const verdict = await runCheck(services, loop, check, params);
        if (!verdict.done) {
            return { done: false, ...(verdict.detail !== undefined ? { detail: verdict.detail } : {}), ...carried };
        }
    }
    // Detail prefers the document's own reason over a passing check's stdout tail, when there is one.
    return { done: true, ...(output.detail !== undefined ? { detail: output.detail } : {}), ...carried };
};
