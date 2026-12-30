import { askRoleModel, roleModelIsSet } from "../agent/models/role-model.js";
import type { Services } from "../composition.js";
import { JUDGE_ANSWER } from "../results/judge.js";
import { judgeChore } from "../results/judge-chore.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import type { Chore } from "../system/chore-clock.js";
import { withAgentExecution } from "../workload/agent-execution.js";

// The hourly judging of quiet conversations (results/judge-chore.ts) with the model that does it, from above the layer the
// results live in: the `conversation-results` job's.

const JUDGE = "conversation-results";
const DEADLINE_MS = 120_000;

export const judgeQuietChore = (services: Services): Chore =>
    judgeChore({
        activity: services.activity,
        agents: services.agents,
        config: services.config,
        conversations: services.conversations,
        logger: services.logger,
        sandboxSettings: services.sandboxSettings,
        transcripts: services.transcripts,
        ask: async (conversationId, prompt) => {
            if (!(await roleModelIsSet(services, JUDGE))) {
                return undefined;
            }
            try {
                const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
                    // The conversation is named so that a provider the owner lets read it is the one that reads it here.
                    askRoleModel(services, execution, JUDGE, { prompt, answer: JUDGE_ANSWER }, AbortSignal.timeout(DEADLINE_MS), { conversationId }),
                );
                return value;
            } catch (error) {
                if (error instanceof RoleModelUnsetError) {
                    return undefined;
                }
                throw error;
            }
        },
    });
