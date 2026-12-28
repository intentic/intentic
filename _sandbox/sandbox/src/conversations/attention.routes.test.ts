import { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { AgentSummarySchema } from "@intentic/sandbox-contract/schemas/agents";
import { type AutomationApproval, AutomationApprovalSchema } from "@intentic/sandbox-contract/schemas/automations";
import { routeAccess } from "@intentic/sandbox-contract/protocol/route-meta";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import { contextAs, type OrpcContext } from "../app-env.js";
import type { Services } from "../composition.js";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { createAttentionRoutes } from "./attention.routes.js";
import { conversationEntry } from "./registry/agents-store.testing.js";
import { personActor } from "../auth/actor.js";

// What the desktop app's status bar reads over the loopback port: the board's Attention cards plus held wakes, and the
// turns producing something, counted by the contract's own rules (models/board/places.ts), for the owner alone.

const NONE = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

const agent = (id: string, status: AgentSummary["status"], extra: Partial<AgentSummary> = {}): AgentSummary =>
    AgentSummarySchema.parse({ id, status, provider: "claude", harness: "claude-code", updatedAt: 10, attention: NONE, ...extra });

const OWNER: MemberTier = "owner";

const asMember = (email: string, role: MemberTier): OrpcContext =>
    contextAs(personActor({ email, tier: role, methods: ["host"] }), { headers: new Headers(), method: "GET", url: "/agents/attention" });

const asOwner = asMember("owner@example.com", OWNER);

const routesOver = (agents: readonly AgentSummary[], held: readonly AutomationApproval[] = []) => {
    let refreshed = 0;
    const services = {
        agents: unstubbed<Services["agents"]>("agents", {
            refreshStandings: async () => {
                refreshed += 1;
            },
            list: () => [...agents],
            entry: (id) => {
                const found = agents.find((one) => one.id === id);
                return found === undefined
                    ? undefined
                    : conversationEntry({ id, ...(found.seal === undefined ? {} : { seal: { since: 1, readers: found.seal.readers ?? [] } }) });
            },
            get: (id) => agents.find((one) => one.id === id),
        }),
        heldWakes: unstubbed<Services["heldWakes"]>("heldWakes", { read: async () => ({ wakes: [...held], unreadable: [] }) }),
        // Members sign in here: loopback mode (no auth) would make every caller the owner.
        auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
    };
    return { routes: createAttentionRoutes(services), refreshed: () => refreshed };
};

test("counts the board's Attention cards, a family once, and the turns producing something", async () => {
    const { routes, refreshed } = routesOver([
        // Parked on a question: a card in Attention.
        agent("asks", "idle", { attention: { ...NONE, question: true } }),
        // Two children of one parent, each needing a plan approved: they ride their family's one card.
        agent("parent", "running"),
        agent("child-a", "idle", { startedBy: "agent:parent", attention: { ...NONE, plan: true } }),
        agent("child-b", "idle", { startedBy: "agent:parent", attention: { ...NONE, plan: true } }),
        // Working: running and resuming produce something; a land in flight and a stop being unwound do not.
        agent("works", "running"),
        agent("resumes", "resuming"),
        agent("lands", "landing"),
        agent("stops", "stopping"),
        // Finished: nothing owed.
        agent("done", "landed"),
    ]);
    // `asks`, the family's one card, and `stops` (a Stop files its card in Attention); `parent`, `works` and `resumes` work.
    expect(await call(routes.attention, undefined, { context: asOwner })).toEqual({ needsYou: 3, working: 3 });
    expect(refreshed()).toBe(1);
});

test("a held automation wake needs the owner too, with no card of its own", async () => {
    const held = AutomationApprovalSchema.safeParse({ id: "wake-1", automationId: "nightly", createdAt: 1 });
    if (!held.success) {
        throw new Error(held.error.message);
    }
    const { routes } = routesOver([], [held.data]);
    expect(await call(routes.attention, undefined, { context: asOwner })).toEqual({ needsYou: 1, working: 0 });
});

test("only the owner reaches it, never a member, a program's token or a panel", () => {
    expect(memberRefusal({ tier: "maintainer" }, "GET", "/agents/attention")).toEqual({
        error: "owner access required",
        floor: "owner",
        reason: "floor",
    });
    expect(memberRefusal({ tier: "guest" }, "GET", "/agents/attention")).toEqual({
        error: "not open to a guest member",
        floor: "viewer",
        reason: "guest",
    });
    expect(memberRefusal({ tier: "owner" }, "GET", "/agents/attention")).toBeUndefined();
    const access = routeAccess("GET", agentsContract.attention["~orpc"].meta);
    expect(access).toMatchObject({ auth: "session", floor: "owner", guest: false, agent: false, panel: false, control: "never" });
});

test("a member's own count is only the conversations they answer for, their subagents through the family's one card", async () => {
    const mine = { email: "ann@example.com", since: 1 };
    const { routes } = routesOver([
        agent("ann-asks", "idle", { owner: mine, attention: { ...NONE, question: true } }),
        agent("ann-works", "running", { owner: mine }),
        // Her conversation's children inherit her as owner and fold under its card.
        agent("ann-child", "idle", { owner: mine, startedBy: "agent:ann-works", attention: { ...NONE, plan: true } }),
        // Somebody else's waiting work is not hers to count.
        agent("bob-asks", "idle", { owner: { email: "bob@example.com", since: 1 }, attention: { ...NONE, question: true } }),
    ]);
    expect(await call(routes.attentionMine, undefined, { context: asMember("Ann@Example.com", "collaborator") })).toEqual({
        needsYou: 2,
        working: 1,
    });
});

// Nobody answers for an automation's run, so counted by whose conversation it is a failed one was on the Agents tile
// inside a sandbox and on none of the icons that lead there.
test("the owner's own count is the Agents tile's: a failed automation run and a held wake wait on them, and on no member", async () => {
    const held = AutomationApprovalSchema.parse({ id: "wake-1", automationId: "nightly", createdAt: 1 });
    const origin = { automationId: "nightly", provider: "schedule" };
    const { routes } = routesOver(
        [agent("a-nightly-1", "error", { origin }), agent("a-nightly-2", "running", { origin: { ...origin, automationId: "hourly" } })],
        [held],
    );
    expect(await call(routes.attentionMine, undefined, { context: asOwner })).toEqual({ needsYou: 2, working: 0 });
    expect(await call(routes.attentionMine, undefined, { context: asMember("ann@example.com", "collaborator") })).toEqual({
        needsYou: 0,
        working: 0,
    });
});

// The board lists a held wake only to those who may read the conversation it continues; a count that took every one said
// "1" on the icon of a sandbox whose board then showed nothing.
test("a held wake that continues a private conversation is counted for its readers alone", async () => {
    const held = AutomationApprovalSchema.parse({ id: "wake-1", automationId: "nightly", createdAt: 1, conversationId: "private" });
    const { routes } = routesOver([agent("private", "idle", { seal: { readers: [{ email: "ann@example.com" }] } })], [held]);
    expect(await call(routes.attentionMine, undefined, { context: asMember("ann@example.com", "maintainer") })).toEqual({ needsYou: 1, working: 0 });
    expect(await call(routes.attentionMine, undefined, { context: asOwner })).toEqual({ needsYou: 0, working: 0 });
    expect(await call(routes.attention, undefined, { context: asOwner })).toEqual({ needsYou: 0, working: 0 });
});

test("every member and guest has a home conversation of their own, derived from who they are", async () => {
    const id = homeConversationId("ann@example.com");
    const home = agent(id, "idle", { home: true, owner: { email: "ann@example.com", since: 1 } });
    const { routes } = routesOver([home]);
    expect(await call(routes.home, undefined, { context: asMember("ann@example.com", "maintainer") })).toEqual({
        conversationId: id,
        agent: { ...home, hears: { asks: true, finished: true } },
        lands: "itself",
    });
    // A collaborator's home may not merge here: what it accepts waits for a maintainer. Bob's is not opened yet.
    expect(await call(routes.home, undefined, { context: asMember("bob@example.com", "collaborator") })).toEqual({
        conversationId: homeConversationId("bob@example.com"),
        lands: "asks",
    });
    expect(homeConversationId("ann@example.com")).not.toBe(homeConversationId("bob@example.com"));
});
