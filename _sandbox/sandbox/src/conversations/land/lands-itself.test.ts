import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { childActor } from "../../auth/principal.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../registry/agents-store.testing.js";
import { landingComes, landsItself } from "./lands-itself.js";

// Whether a card may leave the land to the sandbox: only where its close would land the work, and a turn is on its way.

const ROOT = [{ repo: "root", base: "b0" }];
const LANDS = handsOffRules([]);
const HOLDS_API: Rule = { id: "hold-api", label: "Hold the API", moment: "agent.finished", enabled: true, when: { paths: ["api/**"] }, action: { kind: "verdict", verdict: "hold" } };

it.each<[string, PersistedAgent, readonly Rule[], boolean]>([
    ["work the rules land", isolatedAgent(ROOT), LANDS, true],
    ["a sandbox that lands nothing by itself", isolatedAgent(ROOT), [], false],
    ["a conversation told to land there", isolatedAgent(ROOT, { postures: { autoLand: true } }), [], true],
    ["a conversation kept separate", isolatedAgent(ROOT, { postures: { autoLand: false } }), LANDS, false],
    ["a rule only the touched paths decide", isolatedAgent(ROOT), [HOLDS_API, ...LANDS], false],
    ["a child, whose work goes to its parent", isolatedAgent(ROOT, { identity: { startedBy: childActor("top") } }), LANDS, false],
    ["a home, whose owner decides", isolatedAgent(ROOT, { identity: { home: true } }), LANDS, false],
    ["a conversation in the main tree", conversationEntry({ id: "main" }), LANDS, false],
])("lands by itself: %s", (_case, entry, rules, lands) => {
    expect(landsItself(entry, rules)).toBe(lands);
});

it("counts on a turn from what it started or booked, never from a card with neither", () => {
    expect(landingComes({ subagents: { running: 2 } })).toBe(true);
    expect(landingComes({ scriptRuns: [{ id: "r1", name: "Audit", calls: 3, working: 0, failed: 0, startedAt: 1 }] })).toBe(true);
    expect(landingComes({ next: { kind: "send", at: 5, count: 1 } })).toBe(true);
    expect(landingComes({ subagents: { running: 0 }, scriptRuns: [] })).toBe(false);
});
