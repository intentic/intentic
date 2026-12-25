import { LoopAskSchema, loopOfAsk } from "./fleet-loop.js";

test("an ask keeps the check, the ceilings and the routing it names, and gets ceilings where it names none", () => {
    const target = { conversationId: "rhino-pvf5", isolated: false };
    expect(loopOfAsk(LoopAskSchema.parse({ prompt: "Next.", until: "make check", max: 5, spendUsd: 20, provider: "claude", model: "opus", land: false }), target)).toMatchObject({
        ...target,
        goal: "`make check` exits 0.",
        checks: [{ kind: "command", command: "make check" }],
        maxIterations: 5,
        maxSpendUsd: 20,
        agent: "claude",
        model: "opus",
        autoLand: false,
    });
    expect(loopOfAsk(LoopAskSchema.parse({ prompt: "Next." }), target)).toMatchObject({ output: { kind: "claim" }, checks: [], maxIterations: 10, stallLimit: 2 });
});
