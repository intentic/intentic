import {
    RunnerNeedReplyAnswerSchema,
    type RunnerNeedReplyAnswer,
    runnerNeedReplyUrl,
} from "@intentic/sandbox-contract/protocol/doors/runner-approvals";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Logger } from "pino";
import { askParent } from "../runner-credentials.js";
import type { RunnerIdentity } from "../runner-identity.js";

/** The runner's half of a need answer: the parent decides, with no identity asserted by this machine. */
export const parentNeedReply =
    (identity: RunnerIdentity, logger: Pick<Logger, "warn">) =>
    async (reply: AgentReply): Promise<"settled" | "missing" | { readonly refused: string } | undefined> => {
        try {
            const answer: RunnerNeedReplyAnswer = RunnerNeedReplyAnswerSchema.parse(await askParent(identity, runnerNeedReplyUrl(identity.parentUrl), reply));
            return answer.applied ? "settled" : answer.refused === undefined ? "missing" : { refused: answer.refused };
        } catch (error) {
            // An older parent, or one out of reach, leaves the card parked. It must not fall back to a runner-local need.
            logger.warn({ err: error, requestId: reply.requestId }, "runner: the parent did not take a need answer");
            return undefined;
        }
    };
