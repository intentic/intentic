import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../composition.js";
import { askRoleModel, roleModelIsSet } from "../agent/models/role-model.js";
import { type LeftOpenDeps, onRunSettled, SORT_ANSWER, type SortAsk, type Sorted, sortPrompt } from "../conversations/left-open/left-open.js";
import { loopRunning } from "../loops/loop-runner.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import { withAgentExecution } from "../workload/agent-execution.js";

// What the left-open reaction (conversations/left-open/left-open.ts) is handed from above the conversations layer: the
// `left-open` job's model to sort a closing with, and whether a loop judges the conversation's rounds.

// A sort that has not answered by then is not worth a card's wait; the closing's own lines stand instead.
const DEADLINE_MS = 60_000;

const sortWith =
    (services: Pick<Services, "agentExecution" | "workspace" | "logger"> & Parameters<typeof roleModelIsSet>[0]) =>
    async (conversationId: string, ask: SortAsk): Promise<Sorted | undefined> => {
        if (!(await roleModelIsSet(services, `left-open`))) {
            return undefined;
        }
        try {
            const { value } = await withAgentExecution(services.agentExecution, { localCwd: services.workspace.root }, (execution) =>
                askRoleModel(services, execution, `left-open`, { prompt: sortPrompt(ask), answer: SORT_ANSWER }, AbortSignal.timeout(DEADLINE_MS), {
                    // A provider the owner let read this conversation reads its closing here too.
                    conversationId,
                }),
            );
            return value;
        } catch (error) {
            if (!(error instanceof RoleModelUnsetError)) {
                services.logger.warn({ conversationId, err: errorMessage(error) }, "left open: the sort did not answer, the closing's own lines stand");
            }
            return undefined;
        }
    };

/** Subscribes the reaction; boot-schedulers.ts calls it once. */
export const recordWhatTurnsLeftOpen = (services: Services): (() => void) => {
    const deps: LeftOpenDeps = {
        entryOf: (conversationId) => services.agents.entry(conversationId),
        looped: (conversationId) => loopRunning(services.conversations, conversationId),
        sort: sortWith(services),
        record: async (conversationId, leftOpen) => {
            await services.agents.amendLeftOpen(conversationId, () => leftOpen);
        },
        now: () => Date.now(),
        logger: services.logger,
    };
    return services.events.subscribe("run.settled", (settled) =>
        onRunSettled(deps, settled).catch((cause: unknown) =>
            deps.logger.warn({ err: cause, conversationId: settled.conversationId }, "left open: the closing could not be read"),
        ),
    );
};
