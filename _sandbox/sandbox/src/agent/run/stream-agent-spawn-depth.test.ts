import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { CHILDREN } from "../subagents/child-records.js";
import { childRecordOf } from "../subagents/child-spec.js";
import { spawnDepthOf } from "../subagents/children.js";
import { fileDispatchedChild } from "../../runners/held-turns/dispatched-child-notes.js";
import { maySpawn } from "./stream-agent.js";

// Whether a turn is handed the doors that start agents (its children and workflow runs). A child as deep as the
// delegation depth (subagents/starting/limits.ts) would have every spawn refused by the depth gate (child-gates.ts: depth.at <= depth.most, where at is
// its own depth plus one), so it is offered none of the spawn, steering, workflow, delegate or providers tools at all.

const LEAD = "conv-lead";
const SPEC = { prompt: "Port the renderer", provider: "claude", model: "claude-opus-5" } as const;

const fleetWith = (depths: Readonly<Record<string, number>>) => {
    const { conversations } = memoryFleet();
    for (const [id, depth] of Object.entries(depths)) {
        conversations.holdings(CHILDREN).hold(LEAD, id, childRecordOf(SPEC, depth), id);
    }
    return conversations;
};

test("a turn may spawn while a spawn of its own would still be within the delegation depth", () => {
    const conversations = fleetWith({ "sub-1": 1, "sub-2": 2, "sub-3": 3 });
    // Nobody spawned the lead: depth 0.
    expect(maySpawn(conversations, { conversationId: LEAD }, 3)).toBe(true);
    expect(maySpawn(conversations, { conversationId: "sub-1" }, 3)).toBe(true);
    expect(maySpawn(conversations, { conversationId: "sub-2" }, 3)).toBe(true);
    // Its children would sit at depth 4, past the 3 allowed.
    expect(maySpawn(conversations, { conversationId: "sub-3" }, 3)).toBe(false);
    // Depth 1 lets the lead delegate and nobody under it.
    expect(maySpawn(conversations, { conversationId: LEAD }, 1)).toBe(true);
    expect(maySpawn(conversations, { conversationId: "sub-1" }, 1)).toBe(false);
});

test("a turn an outside wake started spawns nothing", () => {
    const conversations = fleetWith({});
    expect(maySpawn(conversations, { conversationId: LEAD, outsideWake: "webchat" }, 3)).toBe(false);
});

// 2026-12-28: a runner holds no record of a child placed on it, so its turn ran there as one nobody spawned, and was
// offered a fan-out, a watch and the page tools. The parent sends the depth with every turn of it.
test("on a runner, a child sits as deep as its parent's sandbox said with the turn, and a turn sent without one sits at the top", () => {
    const conversations = fleetWith({});
    fileDispatchedChild(conversations, { conversationId: "sub-away", spawnDepth: 2 });
    expect(spawnDepthOf(conversations, "sub-away")).toBe(2);
    expect(maySpawn(conversations, { conversationId: "sub-away" }, 3)).toBe(true);
    expect(maySpawn(conversations, { conversationId: "sub-away" }, 2)).toBe(false);
    fileDispatchedChild(conversations, { conversationId: "sub-away" });
    expect(spawnDepthOf(conversations, "sub-away")).toBe(0);
});
