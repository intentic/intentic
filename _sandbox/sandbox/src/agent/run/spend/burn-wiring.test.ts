import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { createDomainEvents } from "../../../seams/domain-events.js";
import { CHILDREN } from "../../subagents/child-records.js";
import { childRecordOf } from "../../subagents/child-spec.js";
import { beginPulse, endPulse, resetTurnPulses, turnPulseOf } from "../turn/turn-pulse.js";
import type { EndedTurn } from "./burn-rates.js";
import { learnBurnRates } from "./burn-wiring.js";
import { meterTokens, resetTokenMeter } from "./token-meter.js";

it("learns spend from interrupted children but only completed ones teach the time a task takes", () => {
    const { conversations } = memoryFleet();
    const events = createDomainEvents(() => {});
    const observed: EndedTurn[] = [];
    const stop = learnBurnRates({
        conversations,
        events,
        burnRates: unstubbed<Services["burnRates"]>("rates", { turnEnded: async (turn) => { observed.push(turn); } }),
        headroom: unstubbed<Services["headroom"]>("headroom", { onChange: () => () => {} }),
    });
    try {
        const parent = { conversationId: "parent", cwd: WORKSPACE_ROOT };
        for (const id of ["refused", "cancelled", "finished"]) {
            const kid = childRecordOf(parent, { prompt: "work", provider: "claude", model: "opus" }, 1);
            conversations.holdings(CHILDREN).hold("parent", id, kid, id);
            beginPulse({ conversationId: id, turnId: id, provider: "claude", harness: "native", model: "opus", startedAt: 0 });
            meterTokens(turnPulseOf(id), { output: 1000 }, 600_000);
            endPulse(id, id, 700_000);
            events.publish("run.settled", {
                conversationId: id, run: id, actor: undefined, speaker: undefined, closing: "",
                failure: id === "refused" ? "rate_limit" : undefined, ...(id === "cancelled" ? { stopped: true } : {}),
            });
        }
        expect(observed.map((turn) => turn.child)).toEqual([false, false, true]);
        expect(observed.every((turn) => turn.weighted > 0)).toBe(true);
    } finally {
        stop();
        resetTokenMeter();
        resetTurnPulses();
    }
});
