import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { LandOutcome } from "./land.js";
import { services } from "../../harness/route-services.testing.js";
import { childActor } from "../../auth/principal.js";
import { beginTurn } from "../actor/conversation-actors.testing.js";
import {
    type LandBooks,
    type LandingDecision,
    landedOutcomeOf,
    landingDecision,
    type LandingDeps,
    type LandingHooks,
    type LandingTurn,
    askToLandHome,
    decideLanding,
    landTurn,
    resolvesAtOnce,
    settleLandBooks,
} from "./turn-landing.js";
import { conversationEntry, isolatedAgent } from "../registry/agents-store.testing.js";
import { noteLandHeldForWake, takeLandHeldForWake } from "./wake-held.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import { createDomainEvents } from "../../seams/domain-events.js";
import type { AgentWorktrees } from "../worktrees/worktrees.js";
import type { BranchCheckouts } from "../worktrees/branches/branch-checkouts.js";

const verdict = (id: string, label: string, decides: "hold" | "allow"): Rule => ({ id, label, moment: "agent.finished", action: { kind: "verdict", verdict: decides }, enabled: true });
const hold = verdict("hold-all", "Hold everything", "hold");
const allow = verdict("allow-all", "Land everything", "allow");
// Written when a check could still hold work; a turn that reaches its land always ended clean now, so this matches none.
const allowFailing: Rule = { ...verdict("allow-failing", "Land failing work", "allow"), when: { outcome: ["checks-failed"] } };

const held: LandingDecision = {
    mode: "measure",
    writes: [
        { kind: "fired", rule: "hold-all" },
        { kind: "held", content: '"Hold everything" held this work on its branch instead of landing it.' },
    ],
};
test.each<[string, readonly Rule[], boolean | undefined, LandingDecision]>([
    ["with no rule and no override holds, quietly", [], undefined, { mode: "measure", writes: [] }],
    ["with the override on lands, whatever the table says", [hold], true, { mode: "check", writes: [] }],
    ["with the override off holds, quietly", [allow], false, { mode: "measure", writes: [] }],
    ["under an allowing rule lands, and stamps it", [allow], undefined, { mode: "check", writes: [{ kind: "fired", rule: "allow-all" }] }],
    ["under a holding rule holds, stamps it and says so", [hold], undefined, held],
    ["under a rule naming the retired checks-failed outcome is decided by the rest of the table", [allowFailing, hold], undefined, held],
])("a land decision %s", (_case, rules, override, decision) => {
    expect(landingDecision(rules, { repos: ["root"], outcome: "clean" }, override)).toStrictEqual(decision);
});

test("a changed land settles as held on its branch, in the main tree, or in conflict with it", () => {
    const changed: LandOutcome = { landed: false, changed: true, repos: [], diff: { files: 1, insertions: 1, deletions: 0 } };
    expect([landedOutcomeOf({ ...changed, held: true }), landedOutcomeOf({ ...changed, landed: true }), landedOutcomeOf(changed)]).toEqual(["ready", "landed", "conflict"]);
});

// A clash that waited on its card for a Resolve press cost the agent its warm context: up to ten hours later on one
// sandbox. Work meant to land by itself goes back at once; held work waits, as its land does.
describe("a land's clash", () => {
    const plain = isolatedAgent([], { id: "c" });
    const home = isolatedAgent([], { id: "h", identity: { home: true } });
    test.each([
        ["an automatic land's", true, plain, true],
        ["a held land's", false, plain, false],
        ["a home's held land's", false, home, true],
    ] as const)("is %s sent back at once: %p", (_case, automatic, finished, sent) => {
        expect(resolvesAtOnce(automatic, finished)).toBe(sent);
    });
});

describe("whether a turn's end lands anything", () => {
    // Only the registry is real: a turn that goes on to decide its land asks the unstubbed settings store, which names
    // itself.
    const ended = async (ending: Partial<LandingTurn>, conversation: { isolated?: boolean; startedBy?: string } = {}) => {
        const { agents, conversations } = services();
        await beginTurn(conversations, { conversationId: "c", isolated: true, prompt: "p", profile: { agent: "claude", harness: "native" }, ...conversation }, 1);
        const deps = unstubbed<LandingDeps>("deps", { agents, conversations });
        const books: LandBooks = { span: [], branch: "agent/c", outcome: undefined, reconciled: false };
        const land = async (turn: Partial<LandingTurn>): Promise<string> => {
            const whole: LandingTurn = { conversationId: "c", prompt: "p", autoLand: true, failed: false, aborted: false, wake: "none", sync: async () => [], ...turn };
            try {
                for await (const frame of landTurn(deps, unstubbed<LandingHooks>("hooks", {}), whole, books)) {
                    throw new Error(`said ${frame.kind}`);
                }
                return books.reconciled ? "reconciled" : "nothing";
            } catch (error) {
                return String(error).includes("deps.sandboxSettings.get was called") ? "decides" : String(error);
            }
        };
        return { deps, land, did: await land(ending) };
    };

    // What a watch outside sees (a release, a CI run) brings it back for more, and the work does not wait for that; a
    // child's does, since its parent takes the work as finished when it hears from it.
    test.each<[string, Partial<LandingTurn>, Parameters<typeof ended>[1], string]>([
        ["one that failed", { failed: true }, {}, "nothing"],
        ["one that was stopped", { aborted: true }, {}, "nothing"],
        ["one in the shared workspace", {}, { isolated: false }, "nothing"],
        ["one whose own work goes on", { wake: "own" }, {}, "nothing"],
        ["a child's that still watches something outside", { wake: "outside" }, { startedBy: childActor("p") }, "nothing"],
        ["one that watches something outside", { wake: "outside" }, {}, "decides"],
        ["one awaiting nothing", {}, {}, "decides"],
    ])("%s", async (_case, ending, conversation, did) => {
        expect((await ended(ending, conversation)).did).toBe(did);
    });

    test("a land kept for the wake that finishes the work is kept with the turn's own answer, until a turn that fails clears it", async () => {
        const { deps, land } = await ended({ wake: "own" });
        expect(await takeLandHeldForWake(deps, "c")).toStrictEqual({ autoLand: true });
        await land({ wake: "outside" });
        expect(await takeLandHeldForWake(deps, "c")).toBeUndefined();
        await noteLandHeldForWake(deps, "c", {});
        await land({ failed: true, wake: "own" });
        expect(await takeLandHeldForWake(deps, "c")).toBeUndefined();
    });
});

// A land that breaks rather than refuses stays on the card until one goes through; before, the books an ended turn
// settles only logged it, and the card rested on a standing read off the main repo's copy of a branch that never moved.
test("a land that breaks while an ended turn's books settle is kept on the card, in the words it broke with", async () => {
    const { agents, conversations, perf, logger, activity } = services();
    await beginTurn(conversations, { conversationId: "c", isolated: true, prompt: "p", profile: { agent: "claude", harness: "native" } }, 1);
    await agents.recordWorktree("c", [{ repo: "root", base: "a".repeat(40) }]);
    // The checkout lost its link and could not be re-linked: every land stops at its first step.
    const agentWorktrees = unstubbed<AgentWorktrees>("worktrees", { relink: async () => ["root"] });
    const events = createDomainEvents(() => {});
    const broke: unknown[] = [];
    events.subscribe("land.broke", (land) => broke.push(land));
    await settleLandBooks({ agents, conversations, perf, logger, activity, events, agentWorktrees, branchCheckouts: unstubbed<BranchCheckouts>("branchCheckouts", {}) }, "c");
    expect(agents.get("c")?.landFailure).toEqual({ reason: expect.stringContaining("the workspace lost its link"), code: "unlinked", at: expect.any(Number) });
    // And said to whoever reports what goes wrong here (problem-reports/).
    expect(broke).toEqual([{ conversationId: "c", reason: expect.stringContaining("the workspace lost its link"), code: "unlinked" }]);
});

// What a decision reads besides the turn: the settings' rules, the members' grants, and the other conversations.
const deciding = (entries: readonly PersistedAgent[], over: Partial<Parameters<typeof decideLanding>[0]> = {}): Parameters<typeof decideLanding>[0] => ({
    sandboxSettings: unstubbed<LandingDeps["sandboxSettings"]>("sandboxSettings", {}),
    agentWorktrees: unstubbed<LandingDeps["agentWorktrees"]>("agentWorktrees", {}),
    logger: unstubbed<LandingDeps["logger"]>("logger", {}),
    auth: undefined,
    members: unstubbed<LandingDeps["members"]>("members", {}),
    ownerEmail: async () => undefined,
    agents: { entry: (id) => entries.find((entry) => entry.id === id) },
    ...over,
});
const settingsOf = (rules: readonly Rule[]) => unstubbed<LandingDeps["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({ rules }) });
const MAIN = { kind: "main", ruled: true } as const;

// A subagent's work goes to the main tree by itself once its parent is archived (land-target.ts), which is not where work
// under a chat kept separate goes (kept-separate.ts).
test("a subagent's own land is held by the chat it hangs under, unless it or its turn was told to land", async () => {
    const deps = deciding([conversationEntry({ id: "held", postures: { autoLand: false } }), conversationEntry({ id: "other" })], { sandboxSettings: settingsOf([allow]) });
    const modeOf = async (parent: string, posture?: boolean, turnAnswer?: boolean): Promise<string> => {
        const finished = isolatedAgent([], { id: "sub", identity: { startedBy: childActor(parent) }, postures: posture === undefined ? {} : { autoLand: posture } });
        return (await decideLanding(deps, MAIN, finished, turnAnswer, [])).mode;
    };
    expect([await modeOf("held"), await modeOf("other"), await modeOf("held", true), await modeOf("held", undefined, true)]).toEqual(["measure", "check", "check", "check"]);
});

// A home conversation judges its children's work before it takes any (land-target.ts holdsChildren).
test("a child's work is held off a home's checkout, asking no rule; any other parent takes it", async () => {
    const deps = deciding([conversationEntry({ id: "home-1", identity: { home: true } }), conversationEntry({ id: "other" })]);
    const child = isolatedAgent([], { id: "sub-a" });
    expect(await decideLanding(deps, { kind: "parent", parent: "home-1" }, child, undefined, [])).toEqual({ mode: "measure", writes: [] });
    expect(await decideLanding(deps, { kind: "parent", parent: "other" }, child, undefined, [])).toEqual({ mode: "check", writes: [] });
});

const ADA = { email: "ada@example.com", name: "Ada", since: 1 };

// Whether a home lands by itself is its owner's authority at the land (home-conversation.ts homeOwnerLands), never the
// answer its opening latched nor a hold set on it.
test.each([
    { lands: true, latched: undefined, asked: undefined, mode: "check" },
    { lands: true, latched: false, asked: undefined, mode: "check" },
    { lands: true, latched: undefined, asked: false, mode: "check" },
    { lands: false, latched: true, asked: undefined, mode: "measure" },
])("a home's own land follows its owner's grant as it stands at the land: %j", async ({ lands, latched, asked, mode }) => {
    const ada = { email: ADA.email, tier: "guest", agents: "home" } as const;
    const deps = deciding([], {
        auth: unstubbed<NonNullable<LandingDeps["auth"]>>("auth", {}),
        sandboxSettings: settingsOf([]),
        ownerEmail: async () => "owner@example.com",
        members: unstubbed<LandingDeps["members"]>("members", { list: async () => [lands ? { ...ada, lands } : ada] }),
    });
    const home = isolatedAgent([], { id: "home-1", identity: { home: true }, social: { owner: ADA, reactions: [] }, postures: latched === undefined ? {} : { autoLand: latched } });
    expect(await decideLanding(deps, MAIN, home, asked, [])).toEqual({ mode, writes: [] });
});

test("a home whose work was held asks a maintainer in its owner's name; nothing else does", async () => {
    const asked: unknown[] = [];
    const deps = { agents: unstubbed<LandingDeps["agents"]>("agents", { requestLand: async (...args: unknown[]) => void asked.push(args.slice(0, 2)) }) };
    const home = isolatedAgent([], { id: "home-1", identity: { home: true }, social: { owner: ADA, reactions: [] } });
    await askToLandHome(deps, home, "ready");
    await askToLandHome(deps, home, "landed");
    await askToLandHome(deps, { ...home, identity: {} }, "ready");
    expect(asked).toEqual([["home-1", { email: ADA.email, name: "Ada" }]]);
});
