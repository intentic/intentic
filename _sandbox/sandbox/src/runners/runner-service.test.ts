import { unstubbed } from "@intentic/testing";
import type { RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import type { ParentCredentials } from "./runner-credentials.js";
import { runHeldTurn } from "./runner-service.js";

// A dispatch refused as busy must not change who the already-running turn acts for.

test("a busy dispatch leaves the live turn's principal chain untouched", async () => {
    const principalChains = new Map([["c1", { kind: "unreadable" as const, who: ["live"], detail: "the live turn's chain" }]]);
    const services = unstubbed<Services>("runner", {
        runnerParent: { current: unstubbed<ParentCredentials>("parent", { principalChains }) },
        remoteTurns: unstubbed<Services["remoteTurns"]>("turns", { held: () => ({ state: "live", events: 1, acked: 0 }) }),
    });
    const input: RunnerTurn = {
        conversationId: "c1",
        principalChain: { kind: "open" },
        branch: "agent/c1",
        prompt: "another turn",
        provider: "claude",
        harness: "native",
    };
    const frames = [];
    for await (const frame of runHeldTurn(services, input)) {
        frames.push(frame);
    }
    expect(frames).toEqual([expect.objectContaining({ kind: "error", code: "agent-busy" }), { kind: "done" }]);
    expect(principalChains.get("c1")).toEqual({ kind: "unreadable", who: ["live"], detail: "the live turn's chain" });
});
