import { WORKSPACE_ROOT } from "@intentic/constants";
import type { ModelOffer } from "@intentic/sandbox-contract/models/model-offer";
import { modelPinKey } from "@intentic/sandbox-contract/models/model-pins";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import type { AccountReach } from "../../secrets/credential-reach.js";
import { RoleModelUnsetError } from "../../seams/role-model-unset.js";
import { AgentDomainRefusedError, assertAgentExecutionContext, createAgentExecutionService, type AgentExecutionContext, type AgentExecutionService } from "../../workload/agent-execution.js";
import { rootExecutionService } from "../../workload/agent-execution.testing.js";
import type { RoleAsk } from "../../engines/role-answer.js";
import { readRoleAnswer } from "../../engines/role-answer.js";
import type { RouteVerdict } from "./chat-route-decision.js";

/* THE ROUTER, at the seam it spends: askRoleModel is mocked so a test can hand back a reply and see what the router
   makes of it, and the offer is mocked so a test can state what is connected. One reading answers both halves, so what
   a test mostly pins is WHICH halves a given ask puts to a model, and what it never asks at all. */

const ask = jest.fn<(prompt: string) => Promise<string>>();
// Which role each ask named, so a test can pin that both halves spend one list, and it is the routing one.
const roles: string[] = [];
const executions: AgentExecutionContext[] = [];
const modelSet = jest.fn<() => boolean>(() => true);
// What each ask handed over as typed questions, for a setup that reaches a decision model.
const decisions: RoleAsk<RouteVerdict>["decision"][] = [];
// The rung the mocked walk lands on, and the key the answer reports it back as.
const RUNG = { provider: "claude", model: "haiku" };
const RUNG_KEY = modelPinKey(RUNG);

jest.doMock("../models/role-model.js", () => ({
    askRoleModel: async (
        _services: Services,
        execution: AgentExecutionContext,
        role: string,
        request: RoleAsk<RouteVerdict>,
    ) => {
        assertAgentExecutionContext(execution);
        executions.push(execution);
        roles.push(role);
        decisions.push(request.decision);
        const prompt = typeof request.prompt === "string" ? request.prompt : request.prompt(4_000);
        return { value: readRoleAnswer(request.answer, await ask(prompt)), choice: RUNG, skipped: [] };
    },
    roleModelIsSet: async () => modelSet(),
    presetListsNow: async () => ({ low: [{ provider: "claude", model: "claude-haiku-4-5" }], medium: [], high: [{ provider: "claude", model: "claude-opus-5", effort: "high" }] }),
}));

const offer = jest.fn<() => ModelOffer>();
// The reach the offer was read within, as the route handed it over: the asker's AI accounts.
const offeredWithin = jest.fn<(reach: AccountReach | undefined) => void>();
jest.doMock("../models/auto-offer.js", () => ({
    autoOffer: async (_services: Services, _now?: number, reach?: AccountReach) => {
        offeredWithin(reach);
        return offer();
    },
}));
// Who was asked about: the people whose AI accounts the offer is held to.
const reachAsked = jest.fn<(people: readonly string[]) => void>();
const MEMBER_REACH: AccountReach = { kind: "some", lists: [new Set(["claude:work"])], who: ["ann@example.com"] };

const { routeAnswer, routeChat, routerPrompt } = await import("./chat-router.js");

const NOW = 1_700_000_000_000;

const OFFER: ModelOffer = {
    models: [
        { provider: "claude", model: "claude-opus-5", label: "Opus 5", efforts: ["low", "high"] },
        { provider: "claude", model: "claude-haiku-4-5", label: "Haiku 4.5", efforts: ["low"] },
    ],
    accounts: { claude: [{ id: "work", label: "work", windows: [{ short: "5h", left: 62 }] }] },
};

const CARDS: readonly Role[] = [
    {
        id: "backend",
        label: "Backend",
        capabilities: ["github"],
        brief: "Backend work on the api and billing services.",
        context: { repos: ["api", "billing"] },
    },
    { id: "social", label: "Social", capabilities: ["reddit-work", "x-work"], brief: "Posting and replying as the studio." },
    { id: "docs", capabilities: [], workspace: { startIn: "docs" } },
];

const warn = jest.fn();

// The owner's standing preferences live in settings, so a router test states them the way the daemon reads them.
const services = (over: { guidance?: string; cards?: readonly Role[]; execution?: AgentExecutionService } = {}): Services =>
    unstubbed<Services>("services", {
        agentExecution: over.execution ?? rootExecutionService(),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        roles: unstubbed<Services["roles"]>("roles", { list: async () => [...(over.cards ?? CARDS)] }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () =>
                [
                    { id: "reddit-work", kind: "browser", config: { platform: "reddit" } },
                    { id: "x-work", kind: "browser", config: { platform: "x" } },
                    { id: "github", kind: "cli", config: { provider: "github" } },
                ] as Awaited<ReturnType<Services["capabilities"]["list"]>>,
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn } as Partial<Services["logger"]>),
        accountReach: async (_conversation, people = []) => {
            reachAsked(people);
            return people.length === 0 ? { kind: "all" } : MEMBER_REACH;
        },
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => ({ autoModelGuidance: over.guidance ?? "" }) as Awaited<ReturnType<Services["sandboxSettings"]["get"]>>,
        }),
    });

// The three shapes an ask comes in, named the way the two settings produce them.
const BOTH = { prompt: "the invoice totals are off in billing", paths: [] as string[], model: true, role: true };
const MODEL_ONLY = { ...BOTH, role: false };
const ROLE_ONLY = { ...BOTH, model: false };

beforeEach(() => {
    ask.mockReset();
    warn.mockReset();
    roles.splice(0);
    decisions.length = 0;
    executions.length = 0;
    modelSet.mockReturnValue(true);
    offer.mockReset();
    offer.mockReturnValue(OFFER);
    offeredWithin.mockReset();
    reachAsked.mockReset();
});

test("the model half is offered within the asker's own AI accounts, not the whole sandbox's", async () => {
    ask.mockResolvedValue("model: claude:claude-opus-5");
    await routeChat(services(), MODEL_ONLY, undefined, undefined, undefined, "ann@example.com");
    expect(reachAsked).toHaveBeenCalledWith(["ann@example.com"]);
    expect(offeredWithin).toHaveBeenCalledWith(MEMBER_REACH);
});

test("a chat that only wants a role reads nobody's AI accounts", async () => {
    ask.mockResolvedValue("role: backend");
    await routeChat(services(), ROLE_ONLY, undefined, undefined, undefined, "ann@example.com");
    expect(reachAsked).not.toHaveBeenCalled();
});

test("each half's facts go only to a prompt that asks it, and the owner's preferences come before the lists", () => {
    const facts = { ...BOTH, folder: "billing", planMode: true };
    const model = routerPrompt(facts, { offer: OFFER }, NOW, "  Keep the work account for real work.  ");
    expect(model).not.toContain("role");
    expect(model).not.toContain("Opened in the folder");
    expect(model.indexOf("Keep the work account")).toBeGreaterThan(0);
    expect(model.indexOf("Keep the work account")).toBeLessThan(model.indexOf("Models you may choose:"));
    const role = routerPrompt(facts, { roles: CARDS }, NOW);
    expect(role).toContain("- Opened in the folder `billing`.");
    expect(role).not.toContain("Models you may choose:");
    expect(role).not.toContain("plan mode");
});

test("one reply answers both halves, each read against its own list", () => {
    const answer = routeAnswer({ offer: OFFER, roles: CARDS });
    expect(answer.read("role: backend\nmodel: claude:claude-opus-5\neffort: high\naccount: work")).toEqual({
        role: { id: "backend", token: "backend" },
        model: { pick: { provider: "claude", model: "claude-opus-5", effort: "high", account: "work" }, token: "claude:claude-opus-5" },
    });
    expect(answer.unusable(answer.read("role: none\nmodel: claude:claude-opus-5"))).toBeUndefined();
    // A keyed reply that answered the model and skipped the role line means no role, the safe answer, rather
    // than a rung that ignored its instructions and cost the model pick with it.
    expect(answer.read("model: claude:claude-opus-5").role).toEqual({ id: undefined, token: "none" });
    expect(answer.unusable(answer.read("model: claude:claude-opus-5"))).toBeUndefined();
});

test("an answer off either list is a rung that ignored it, not a softer answer", () => {
    const answer = routeAnswer({ offer: OFFER, roles: CARDS });
    expect(answer.unusable(answer.read("role: frontend\nmodel: claude:claude-opus-5"))).toBe(`named "frontend", which is no role here`);
    expect(answer.unusable(answer.read("role: backend\nmodel: openai:gpt-9"))).toBe(`named "openai:gpt-9", which is not on the list it was given`);
    // Prose answers both questions badly at once, and both halves say so rather than one of them quietly passing.
    expect(answer.unusable(answer.read("Opus, obviously"))).toBe(`named "Opus,", which is no role here; named no model at all`);
});

test("asked only about the role, a bare id is a whole answer", () => {
    const answer = routeAnswer({ roles: CARDS });
    expect(answer.read("backend")).toEqual({ role: { id: "backend", token: "backend" } });
    expect(answer.read("`Social`.")).toEqual({ role: { id: "social", token: "Social" } });
    expect(answer.read("Role: backend\nbecause it mentions billing")).toEqual({ role: { id: "backend", token: "backend" } });
    expect(answer.unusable(answer.read("None."))).toBeUndefined();
    expect(answer.unusable(answer.read("I think the backend role fits"))).toBe(`named "I", which is no role here`);
    // Nothing about the model is read when nothing about it was asked.
    expect(answer.read("backend").model).toBeUndefined();
});

test("both settings on: one reading, one role, and both verdicts come back with the model that gave them", async () => {
    ask.mockResolvedValue("role: backend\nmodel: claude:claude-opus-5\neffort: high\naccount: work");
    const route = await routeChat(services(), { ...BOTH, paths: ["billing/src/totals.ts"] }, undefined);
    expect(roles).toEqual(["model-router"]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(route).toEqual({
        role: { id: "backend", reason: "The message reads like Backend's work." },
        model: {
            pick: { provider: "claude", model: "claude-opus-5", effort: "high", account: "work" },
            reason: "Read the opening message as work for Opus 5 at high effort on work.",
        },
        judge: RUNG_KEY,
    });
});

test("role matching on, auto model off: no allowance is read, and nothing is said about the model", async () => {
    ask.mockResolvedValue("backend");
    const route = await routeChat(services(), ROLE_ONLY, undefined);
    expect(route).toEqual({ role: { id: "backend", reason: "The message reads like Backend's work." }, judge: RUNG_KEY });
    // An offer costs live allowance readings; a chat that only wants a role is not charged for them.
    expect(offer).not.toHaveBeenCalled();
});

test("a setup's decision model is put the same chat as typed questions, and the owner's lists say what the weight runs on", async () => {
    ask.mockResolvedValue("role: backend\nmodel: claude:claude-opus-5");
    await routeChat(services(), { ...BOTH, folder: "marketing", planMode: true }, undefined);
    expect(decisions[0]?.request.state).toBe(
        [
            "Opening message: the invoice totals are off in billing",
            "",
            "Facts about the chat:",
            "- Opened in the folder `marketing`.",
            "- The chat opens in plan mode: it is being asked to think the work through before touching anything.",
        ].join("\n"),
    );
    expect(decisions[0]?.read({ role: { choice: "backend", probability: 0.9 }, weight: { choice: "heavy", probability: 0.9 } })).toEqual({
        role: { id: "backend", token: "backend" },
        model: { pick: { provider: "claude", model: "claude-opus-5", effort: "high" }, token: "heavy" },
    });
});

test("written preferences for the model choice are sentences, so only a model that reads them is asked", async () => {
    ask.mockResolvedValue("role: backend\nmodel: claude:claude-opus-5");
    await routeChat(services({ guidance: "Cheap work goes to Haiku." }), BOTH, undefined);
    expect(decisions).toEqual([undefined]);
    // They say nothing about roles.
    await routeChat(services({ guidance: "Cheap work goes to Haiku." }), ROLE_ONLY, undefined);
    expect(Object.keys(decisions[1]?.request.questions ?? {})).toEqual(["role"]);
});

test("nothing connected is answered plainly, with no model asked at all", async () => {
    offer.mockReturnValue({ models: [], accounts: {} });
    const route = await routeChat(services(), MODEL_ONLY, undefined);
    expect(route).toEqual({ model: { reason: "Nothing connected can run a turn right now, so this chat keeps the model it had." } });
    expect(roles).toEqual([]);
});

test("one runnable model is not a choice, and no reading is spent confirming it", async () => {
    offer.mockReturnValue({ models: [OFFER.models[1]!], accounts: OFFER.accounts });
    const route = await routeChat(services(), MODEL_ONLY, undefined);
    expect(route).toEqual({
        model: { pick: { provider: "claude", model: "claude-haiku-4-5" }, reason: "Haiku 4.5 is the only model with allowance left." },
    });
    expect(roles).toEqual([]);
});

test("a chat opened in a folder exactly one role works in is that role's, and only the model is asked", async () => {
    ask.mockResolvedValue("model: claude:claude-opus-5");
    const route = await routeChat(services(), { ...BOTH, folder: "docs" }, undefined);
    expect(route.role).toEqual({ id: "docs", reason: "Opened in docs, which docs works in." });
    expect(ask.mock.calls[0]?.[0]).not.toContain("Roles:");
    // With nothing else to ask, a folder match spends no reading at all.
    expect(await routeChat(services(), { ...ROLE_ONLY, folder: "api" }, undefined)).toEqual({
        role: { id: "backend", reason: "Opened in api, which Backend works in." },
    });
    expect(ask).toHaveBeenCalledTimes(1);
});

// Routing a fenced asker onto a role they cannot wear would open the chat on one that refuses every message, so the
// candidates are cut to their own folders first — and a fence holding none ends the role half before any model is asked.
test("a role that only has a name waits to be called: no chat is matched to it", async () => {
    const teni: Role = { id: "teni", label: "Teni", capabilities: [], wakeWord: "Teni" };
    await routeChat(services({ cards: [teni] }), ROLE_ONLY, undefined);
    expect(ask).not.toHaveBeenCalled();

    ask.mockResolvedValue("role: backend");
    await routeChat(services({ cards: [teni, ...CARDS] }), ROLE_ONLY, undefined);
    expect(ask.mock.calls[0]?.[0]).toContain("backend");
    expect(ask.mock.calls[0]?.[0]).not.toContain("teni");
});

test("a fenced asker is routed only within their own folders, and none there means no call", async () => {
    expect(await routeChat(services(), { ...ROLE_ONLY, folder: "docs" }, ["docs/"])).toEqual({
        role: { id: "docs", reason: "Opened in docs, which docs works in." },
    });
    expect(await routeChat(services(), ROLE_ONLY, ["finance/"])).toEqual({ role: { reason: "No roles to route onto." } });
    expect(ask).not.toHaveBeenCalled();
});

test("a spent chain takes nothing with it: every half says why, and what settled itself still stands", async () => {
    ask.mockRejectedValue(new Error("every account is out of allowance"));
    const route = await routeChat(services(), { ...BOTH, folder: "docs" }, undefined);
    expect(route).toEqual({
        // Matched on the folder before any model was asked, so the failure below cannot take it away.
        role: { id: "docs", reason: "Opened in docs, which docs works in." },
        model: { reason: "Couldn't choose a model: every account is out of allowance" },
    });
    expect(warn).toHaveBeenCalledWith({ err: expect.any(Error) }, "chat router: no answer, the chat keeps what it had");
});

// Routing with no model is how it is switched off: a setting, which every chat used to open on as an error.
test("routing switched off says nothing about roles, and tells an Auto chat which job picks its model", async () => {
    ask.mockRejectedValue(new RoleModelUnsetError("model-router"));
    expect(await routeChat(services(), ROLE_ONLY, undefined)).toEqual({});
    expect(await routeChat(services(), BOTH, undefined)).toEqual({
        model: { reason: `Auto picks a model only when "New chat routing" has one in Sandbox ▸ Agent ▸ Jobs, so this chat keeps the model it had.` },
    });
    expect(warn).not.toHaveBeenCalled();
});

test.each([false, true])("owns and releases independent router execution when the model fails=%s", async (fails) => {
    const service = rootExecutionService();
    const admit = jest.spyOn(service, "admit");
    const close = jest.spyOn(service, "close");
    const acquire = jest.spyOn(service, "acquire");
    if (fails) { ask.mockRejectedValue(new Error("router unavailable")); }
    else { ask.mockResolvedValue("backend"); }

    await routeChat(services({ execution: service }), ROLE_ONLY, undefined);

    expect(executions).toHaveLength(1);
    expect(executions[0]?.cwd).toBe("/work");
    expect(() => assertAgentExecutionContext(executions[0]!)).toThrow(AgentDomainRefusedError);
    const admission = acquire.mock.calls[0]![0];
    expect(admit).toHaveBeenCalledTimes(1);
    expect(acquire).toHaveBeenCalledWith(admission, { localCwd: "/work" });
    expect(close).toHaveBeenCalledWith(admission);
    expect(() => service.acquire(admission, { localCwd: "/work" })).toThrow(AgentDomainRefusedError);
});

test("an unplaced unprivileged router refuses rather than falling back to a model or an unread route", async () => {
    const readProtectedPolicy = async () => ({ agentDomain: "unprivileged" as const });
    const service = createAgentExecutionService(readProtectedPolicy, () => undefined);
    const close = jest.spyOn(service, "close");

    await expect(routeChat(services({ execution: service }), ROLE_ONLY, undefined)).rejects.toBeInstanceOf(AgentDomainRefusedError);

    expect(ask).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
});

test("router model domain refusals survive fallback unchanged and release the helper", async () => {
    const refusal = new AgentDomainRefusedError("router context was released");
    ask.mockRejectedValue(refusal);
    await expect(routeChat(services(), ROLE_ONLY, undefined)).rejects.toBe(refusal);
    expect(warn).not.toHaveBeenCalled();
    expect(() => assertAgentExecutionContext(executions[0]!)).toThrow(AgentDomainRefusedError);
});

test("an unset router and deterministic route never admit independent execution", async () => {
    const service = rootExecutionService();
    const admit = jest.spyOn(service, "admit");
    modelSet.mockReturnValue(false);
    expect(await routeChat(services({ execution: service }), ROLE_ONLY, undefined)).toEqual({});
    expect(await routeChat(services({ execution: service }), { ...ROLE_ONLY, folder: "api" }, undefined)).toEqual({
        role: { id: "backend", reason: "Opened in api, which Backend works in." },
    });
    expect(admit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
});
