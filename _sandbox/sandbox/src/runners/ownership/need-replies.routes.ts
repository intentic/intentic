import { RunnerNeedReplyRequestSchema, type RunnerNeedReplyAnswer } from "@intentic/sandbox-contract/protocol/doors/runner-approvals";
import { isNeedId, isOpenNeed } from "@intentic/sandbox-contract/schemas/needs";
import type { Context } from "hono";
import { applyReply } from "../../agent/run/turn/turn-interactions.js";
import type { Services } from "../../composition.js";
import { worktreeOf } from "../../conversations/registry/agents-store.js";
import { bearerPeer } from "../../peers/peer-store.js";

// The parent's half of a runner's need answer. It deliberately accepts no Caller: only the ordinary parent-to-runner
// reply door carries a verified person, and a credential release still refuses this unattributed path.

/** Answers a need only when its conversation is placed on the runner that asked. */
export const createRunnerNeedReplyRoute =
    (services: Pick<Services, "runners" | "agents" | "needs" | "cards" | "conversations" | "auth">) =>
    async (c: Context): Promise<Response> => {
        const runner = await bearerPeer(services.runners, c);
        if (runner instanceof Response) {
            return runner;
        }
        const body = RunnerNeedReplyRequestSchema.safeParse(await c.req.json().catch(() => undefined));
        if (!body.success || !isNeedId(body.data.requestId)) {
            return c.json({ error: "invalid need reply" }, 400);
        }
        const need = await services.needs.get(body.data.requestId);
        const placed = need !== undefined && worktreeOf(services.agents.entry(need.conversationId))?.runner === runner;
        if (need === undefined || !isOpenNeed(need) || !placed) {
            return c.json({ applied: false } satisfies RunnerNeedReplyAnswer);
        }
        // No runner-supplied identity reaches the need's own mayAnswer check. A release addressed to named approvers
        // therefore stays parked, while an ordinary need settles exactly as it does at the parent's card door.
        const applied = await applyReply(services, body.data);
        return c.json(
            applied !== "settled" && applied !== "missing"
                ? ({ applied: false, refused: applied.refused } satisfies RunnerNeedReplyAnswer)
                : ({ applied: applied === "settled" } satisfies RunnerNeedReplyAnswer),
        );
    };
