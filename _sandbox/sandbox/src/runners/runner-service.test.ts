import { unstubbed } from "@intentic/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import { createRemoteTurns } from "./held-turns/remote-turns.js";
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

// The runner puts its quiet checkouts away by itself, and the parent, which knows nothing of it, may send a turn just then.
test("a turn dispatched while its checkout is being put away starts once that is done, rather than failing as busy", async () => {
    const { conversations } = memoryFleet();
    const begun: string[] = [];
    const services = unstubbed<Services>("runner", {
        runnerParent: { current: unstubbed<ParentCredentials>("parent", { principalChains: new Map() }) },
        remoteTurns: createRemoteTurns(),
        conversations,
        config: unstubbed<Services["config"]>("config", { historyRoot: "/nowhere" }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere" }),
        agents: unstubbed<Services["agents"]>("agents", { clearArchived: async () => {}, entry: () => undefined }),
        turns: unstubbed<Services["turns"]>("doors", {
            async *stream(turn) {
                begun.push(turn.prompt);
                yield { kind: "done" };
            },
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {}, info: () => {} }),
    });
    const input: RunnerTurn = { conversationId: "c1", principalChain: { kind: "open" }, branch: "agent/c1", prompt: "another turn", provider: "claude", harness: "native" };
    let ending: Promise<AgentEvent[]> | undefined;
    await conversations.withRewindLease("c1", async () => {
        ending = Array.fromAsync(runHeldTurn(services, input));
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(begun).toEqual([]);
    });
    expect(await ending).toEqual([{ kind: "done" }]);
    expect(begun).toEqual(["another turn"]);
});
