import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Services } from "../../../composition.js";
import type { DecisionAnswers, DecisionRequest } from "../../../engines/decision.js";
import { endpointConfigOf } from "../../../endpoints/local-model.js";
import { askSystemOne, DecisionServerAsleepError } from "../../../endpoints/decisions/systemone.js";
import { assertAgentExecutionContext, type AgentExecutionContext } from "../../../workload/agent-execution.js";

// A helper job's typed question put to a decision model: the sealed request's counterpart (sealed-request.ts) for a model
// no agent loop can run on, since it writes nothing. The daemon asks its server itself, so no runtime is planned and no
// gateway stands in front; the shield reads the whole question here instead, as it reads a sealed prompt.

export interface SealedDecisionAsk {
    // The daemon-issued execution context the job runs under: the authority to ask anything at all.
    readonly execution: AgentExecutionContext;
    readonly provider: AgentProvider;
    readonly model: string;
    readonly decision: DecisionRequest;
    // Whether to wait for this sandbox's own model to load where it was not running. The job is short of time and another
    // model of its setup can answer now, so only the last one is waited for; either way it is started for the next ask.
    readonly waitForLoad: boolean;
    readonly conversationId?: string | undefined;
    readonly signal: AbortSignal;
}

export type SealedDecisionDeps = Pick<Services, "capabilities" | "logger" | "privacyShield" | "wakeLocalModel">;

// The questions as the provider may read them, and the answers read back against the job's own. Read back by place, never
// by restoring words: an option's name is what the job switches on, and the shield may have masked one (a role called
// after a person).
const sealDecision = async (services: SealedDecisionDeps, ask: SealedDecisionAsk) => {
    const { prompt } = await services.privacyShield.seal({
        provider: ask.provider,
        harness: "native",
        conversationId: ask.conversationId,
        prompt: JSON.stringify(ask.decision),
        direct: true,
    });
    // SAFETY: the shield replaces words inside the text it is handed, and the names are checked against the job's below.
    const sent = JSON.parse(prompt) as DecisionRequest;
    const names = Object.entries(ask.decision.questions).map(([id, question], at) => {
        const [sentId, sentQuestion] = Object.entries(sent.questions)[at] ?? [];
        const own = Object.keys(question.options);
        const masked = Object.keys(sentQuestion?.options ?? {});
        if (sentId === undefined || masked.length !== own.length) {
            throw new Error("the privacy shield masked two of the answers alike, so nothing was sent");
        }
        return { id, sentId, option: new Map(masked.map((name, place) => [name, own[place] ?? name])) };
    });
    const readBack = (answers: DecisionAnswers): DecisionAnswers =>
        Object.fromEntries(
            names.flatMap(({ id, sentId, option }) => {
                const answer = answers[sentId];
                return answer === undefined ? [] : [[id, { ...answer, choice: option.get(answer.choice) ?? answer.choice }]];
            }),
        );
    return { sent, readBack };
};

/** One typed question set, answered by a decision model on one of this sandbox's connections. */
export const runSealedDecision = async (services: SealedDecisionDeps, ask: SealedDecisionAsk): Promise<DecisionAnswers> => {
    assertAgentExecutionContext(ask.execution);
    const id = endpointIdOf(ask.provider);
    const capability = id === undefined ? undefined : await services.capabilities.get(id);
    const config = capability === undefined ? undefined : endpointConfigOf(capability);
    if (id === undefined || config === undefined) {
        throw new Error(`${ask.model} is on no connection of this sandbox, so there is nowhere to ask it.`);
    }
    const { sent, readBack } = await sealDecision(services, ask);
    // The shield's read does not hold the authority for the request, and the caller may have left meanwhile.
    assertAgentExecutionContext(ask.execution);
    ask.signal.throwIfAborted();
    const once = async (): Promise<DecisionAnswers> => readBack(await askSystemOne(config, ask.model, sent, { signal: ask.signal }));
    try {
        return await once();
    } catch (error) {
        if (!(error instanceof DecisionServerAsleepError) || capability?.kind !== "localmodel") {
            throw error;
        }
        const waking = services.wakeLocalModel(id);
        if (!ask.waitForLoad) {
            waking.catch((cause: unknown) => services.logger.warn({ err: cause, id }, "decision model: could not be started again"));
            throw new DecisionServerAsleepError("was not running, and is starting now");
        }
        if (!(await waking)) {
            throw error;
        }
        ask.signal.throwIfAborted();
        return await once();
    }
};
