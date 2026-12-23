import { type DecisionQuestion, decisionPrompt, decisionReply, sureChoice } from "../../engines/decision.js";
import type { RoleAsk } from "../../engines/role-answer.js";
import type { Services } from "../../composition.js";
import type { ChildWeight } from "../../runners/child-placement.js";
import { AgentDomainRefusedError, withAgentExecution } from "../../workload/agent-execution.js";
import { askRoleModel, roleModelIsSet } from "./role-model.js";

/* HOW HEAVY A SUBAGENT'S TASK READS (model role `subagent-sizing`), asked only when it matters: a spawned child nobody
   placed could take one of a runner's last free slots while this sandbox still has room for light work
   (runners/child-placement.ts roomContested). One cheap classification over the task its parent wrote, so the heavier
   sibling gets the runner and the one that only reads stays here. Every way it fails to answer reads heavy, which places
   the child exactly as it would be placed with no sizing at all: the helper can only keep a runner slot free, never take
   one away. */

// The task's head says what it is for; a long prompt's tail is detail the classification does not need.
const TASK_MAX_CHARS = 1_500;
// Held inside the spawn, so short: past this the child is placed as heavy, as if nobody had asked.
const SIZING_DEADLINE_MS = 4_000;
// What a decision model may take of it while another model is left to ask.
const SIZING_PATIENCE_MS = 1_500;

const SIZE: DecisionQuestion = {
    instructions:
        "How much CPU and memory will this subagent need on the machine it runs on? When it could go either way, or it verifies its work with tests or a build, answer heavy.",
    options: {
        heavy: "Builds, compiles, runs test suites, type-checks a project, installs dependencies, or anything else that keeps CPUs busy for minutes",
        light: "Mostly reads, searches, reviews, plans or writes text and small edits, running nothing heavier than a search",
    },
};

const weightOf = (word: string | undefined): ChildWeight | undefined => (word === "heavy" || word === "light" ? word : undefined);

// The task as its parent wrote it: the prompt, and the title shown on its row where it has one.
interface SizedTask {
    readonly prompt: string;
    readonly description?: string | undefined;
}

export const sizingAsk = (spec: SizedTask): RoleAsk<string | undefined> => {
    const task = spec.prompt.trim();
    const state = [
        ...(spec.description === undefined ? [] : [`TITLE: ${spec.description}`]),
        `TASK HANDED TO A SUBAGENT: ${task.length <= TASK_MAX_CHARS ? task : `${task.slice(0, TASK_MAX_CHARS)}\n… (truncated)`}`,
    ].join("\n");
    return {
        prompt: decisionPrompt(state, SIZE),
        answer: decisionReply(SIZE),
        decision: { request: { state, questions: { size: SIZE } }, patienceMs: SIZING_PATIENCE_MS, read: (answers) => sureChoice(answers, "size") },
    };
};

/** The weight a child's task reads as; heavy whenever the role is off, slow, refused or answers something else. */
export const sizeChild = async (services: Services, spec: SizedTask, parentConversationId: string): Promise<ChildWeight> => {
    try {
        if (!(await roleModelIsSet(services, "subagent-sizing"))) {
            return "heavy";
        }
        const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
            askRoleModel(services, execution, "subagent-sizing", sizingAsk(spec), AbortSignal.timeout(SIZING_DEADLINE_MS), {
                // The task is the parent's words: a provider the shield lets read that conversation may read them here.
                conversationId: parentConversationId,
            }),
        );
        return weightOf(value) ?? "heavy";
    } catch (error) {
        if (error instanceof AgentDomainRefusedError) {
            throw error;
        }
        services.logger.info({ err: error, parent: parentConversationId }, "subagents: sizing did not answer, the child is placed as heavy work");
        return "heavy";
    }
};
