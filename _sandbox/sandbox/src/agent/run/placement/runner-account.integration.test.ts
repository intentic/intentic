import { rm } from "node:fs/promises";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { collect } from "../../../harness/route-client.testing.js";
import { realCheckout } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import type { SeatRefusal } from "../../providers/claude/claude-seats.js";
import { memorySeats, scriptedSeatCheck, STILL_OFF } from "../../providers/claude/claude-seat-check.testing.js";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import { streamAgent } from "../stream-agent.js";

// A conversation on a runner whose Claude account its organisation switched off: the parent's own path (streamAgent
// through the runner placement), with only the runner's end replaced by what it relays, so the turn the runner is sent is
// read as it leaves this sandbox.

const sent: RoutedTurn[] = [];
let relayed: readonly AgentEvent[] = [];
jest.doMock("./runner-child-note.js", () => ({
    mirrorOpensOnParent: () => false,
    async *dispatchToRunner(_services: unknown, input: RoutedTurn): AsyncGenerator<AgentEvent> {
        sent.push(input);
        yield* relayed;
    },
}));

const tempDirs: string[] = [];
afterEach(async () => {
    sent.length = 0;
    relayed = [];
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const roomy = { measuredAt: Date.now(), groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 20 }]) };

test("a runner's turn on a switched-off account is sent on another that can serve, and the conversation moves there", async () => {
    const made = await realCheckout("runner-seat");
    tempDirs.push(made.root);
    const marks: Record<string, SeatRefusal> = {};
    const s: Services = services({
        ...recordingTurnStores().overrides,
        git: { sync: async () => ({ status: "current" }) },
        agentWorktrees: made.worktrees,
        runners: unstubbed<Services["runners"]>("runners", { enrolled: async () => true }),
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => [
                { id: "seatless", label: "seatless", connectedAt: 0 },
                { id: "spare", label: "spare", connectedAt: 1 },
            ],
        }),
        claudeSeats: memorySeats(marks),
        claudeSeatCheck: scriptedSeatCheck({ seats: memorySeats(marks), answer: () => STILL_OFF }).check,
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ seatless: roomy, spare: roomy }) }),
    });

    // Its first turn ran on the runner under the account this sandbox lent it, which the conversation now remembers.
    relayed = [{ kind: "session", sessionId: "s-remote", account: "seatless" }, { kind: "done" }];
    await collect(streamAgent(s, { prompt: "start", conversationId: "runner-seat", placement: { kind: "runner", id: "r-1" } }, undefined));
    expect(s.agents.entry("runner-seat")?.profile.account).toBe("seatless");

    // Then its organisation switched Claude Code off for that account.
    marks["seatless"] = { at: Date.now(), reason: "Your organization has disabled Claude Code." };
    relayed = [{ kind: "done" }];
    await collect(streamAgent(s, { prompt: "go on", conversationId: "runner-seat" }, undefined));

    expect(sent.map((turn) => turn.account)).toEqual([undefined, "spare"]);
    expect(s.agents.entry("runner-seat")?.profile.account).toBe("spare");
});
