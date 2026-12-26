import { errorMessage } from "@intentic/base/errors";
import { supervising } from "@intentic/sandbox-contract/models/agent-standing";
import type { Services } from "../composition.js";
import { askRoleModel, roleModelIsSet } from "../agent/models/role-model.js";
import { awaitingWake } from "../conversations/actor/conversation-state.js";
import { subagentCountsOf } from "../conversations/actor/subagent-roster.js";
import { type LeftOpenDeps, onRunSettled, onRunStarted, SORT_ANSWER, type SortAsk, type Sorted, sortPrompt, whatHappened } from "../conversations/left-open/left-open.js";
import type { Happened } from "../conversations/left-open/left-open-read.js";
import { reposOf } from "../conversations/registry/agents-store.js";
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

// What a land or a push that went settles by itself (left-open.ts whatHappened): a land for the conversation whose work it
// was, a push of a repository for every conversation whose work in it had landed by then.
const settleByHappening = (services: Services): (() => void)[] => {
    const settle = (conversationId: string, happened: Happened): void => {
        services.agents.amendLeftOpen(conversationId, (held) => ({ ...held, leftOpen: whatHappened(held.leftOpen, happened) })).catch((cause: unknown) =>
            services.logger.warn({ err: cause, conversationId, happened }, "left open: what happened could not be taken off the card"),
        );
    };
    return [
        services.events.subscribe("workspace", (event) => (event.event === "agent.landed" && event.outcome === "landed" ? settle(event.agentId, `land`) : undefined)),
        services.pushRuns.onSettled((run) => {
            if (run.status !== "passed") {
                return;
            }
            for (const { id } of services.agents.list()) {
                const entry = services.agents.entry(id);
                if (entry?.leftOpen !== undefined && reposOf(entry).some(({ repo, landedTip }) => repo === run.repo && landedTip !== undefined)) {
                    settle(id, `push`);
                }
            }
        }),
    ];
};

const goesOn = ({ conversations }: Pick<Services, "conversations">, id: string): boolean => {
    const state = conversations.state(id);
    return (state !== undefined && awaitingWake(state)) || supervising({ scriptRuns: state?.scriptRuns, subagents: subagentCountsOf(conversations, id) });
};

/** Subscribes the reaction; boot-schedulers.ts calls it once. */
export const recordWhatTurnsLeftOpen = (services: Services): (() => void) => {
    const deps: LeftOpenDeps = {
        entryOf: (conversationId) => services.agents.entry(conversationId),
        looped: (conversationId) => loopRunning(services.conversations, conversationId),
        goesOn: (conversationId) => goesOn(services, conversationId),
        landed: (conversationId) => services.agents.standingOf(conversationId) === `landed`,
        sort: sortWith(services),
        record: async (conversationId, change) => {
            await services.agents.amendLeftOpen(conversationId, change);
        },
        stale: services.agents.setLeftOpenStale,
        now: () => Date.now(),
        logger: services.logger,
    };
    const read = services.events.subscribe("run.settled", (settled) =>
        onRunSettled(deps, settled).catch((cause: unknown) =>
            deps.logger.warn({ err: cause, conversationId: settled.conversationId }, "left open: the closing could not be read"),
        ),
    );
    const began = services.events.subscribe("run.started", (started) => onRunStarted(deps, started));
    const stops = [read, began, ...settleByHappening(services)];
    return () => {
        for (const stop of stops) {
            stop();
        }
    };
};
