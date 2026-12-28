import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { GateCard } from "@intentic/sandbox-contract/schemas/queued-need";
import { RUNNER_CAPABILITIES } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import { auditRequests } from "../audit/audit-http.js";
import { ensureMaintainer, ensureOwner } from "../auth/owner-gates.js";
import { type AgentPressed, pressOf } from "../auth/pressed.js";
import type { Services } from "../composition.js";
import { recordTurnStanding, type TurnStanding } from "../conversations/actor/turn-standing.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { ASKED_IN, askHarness, OWNER } from "../guard/person-gate.testing.js";
import { createTurnTaint, NO_TAINT, publishTurnTaint } from "../guard/turn-taint.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { inertAudit, services } from "../harness/route-services.testing.js";
import { provenTurnHeaders } from "../seams/workload-stamp.testing.js";
import { agentPresses, MANAGE_WHY_HEADER, mayLeaveRunner } from "./manage-gate.js";

// (2026-12-28) An agent asked for one of the editor's own actions was refused before anyone was asked, whatever the
// guardrails said, and told its person which button to look for.

const AGENT = { "x-intentic-agent": "per-boot", "content-type": "application/json" };
const COLLABORATOR = "cole@corp.com";
const harness = askHarness();
beforeEach(() => {
    harness.reset();
    harness.turnStarts();
});

interface World {
    readonly guardrails?: Partial<Guardrails>;
    readonly people?: readonly string[];
    readonly members?: Awaited<ReturnType<Services["members"]["list"]>>;
    readonly conversations?: Record<string, Partial<PersistedAgent>>;
    readonly over?: Partial<Services>;
}

// The gate over handlers that answer as the daemon's do: refused unless the person, or this press, passes their own gate.
const world = ({ guardrails = { posture: "comfort" }, people = [OWNER], members = [], conversations = {}, over = {} }: World = {}) => {
    const entries: Record<string, PersistedAgent> = {
        [ASKED_IN]: conversationEntry({ id: ASKED_IN, identity: { people: [...people] } }),
        ...Object.fromEntries(Object.entries(conversations).map(([id, entry]) => [id, conversationEntry({ id, ...entry })])),
    };
    const composed = services({
        // Nobody's bearer passes here, so what a handler's gate lets through is the press alone.
        auth: { authorize: async () => { throw new Error("no bearer"); }, authorizeOwner: async () => { throw new Error("no bearer"); } },
        guardrails: guardrailsAt(guardrails),
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => entries[id] }),
        members: unstubbed<Services["members"]>("members", { list: async () => [...members] }),
        ownerEmail: async () => OWNER,
        ...over,
    });
    const done: { path: string; body: unknown; as: AgentPressed | undefined }[] = [];
    const audit = inertAudit();
    const app = new Hono<AppEnv>();
    app.use("*", auditRequests(audit));
    app.use("*", agentPresses(composed, harness.deps));
    app.all("*", async (c) => {
        await ensureMaintainer(composed, c.req.raw.headers);
        done.push({ path: c.req.path, body: await c.req.json().catch(() => undefined), as: pressOf(c.req.raw.headers) });
        return c.json({ ok: true });
    });
    app.onError((error, c) => c.json({ code: (error as { code?: string }).code ?? "error" }, 403));
    const press = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { ...AGENT, ...provenTurnHeaders(ASKED_IN) }) => {
        const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, text };
    };
    return { composed, press, done, recorded: audit.recorded };
};

const LAND = `/agents/${ASKED_IN}/land`;

test("comfort: an agent's press is done at once, past the handler's own gate, as that conversation", async () => {
    const { press, done } = world();
    expect((await press("POST", LAND, {})).status).toBe(200);
    expect(done).toEqual([{ path: LAND, body: {}, as: { conversationId: ASKED_IN } }]);
    expect(harness.raised()).toEqual([]);
});

test("a press marks its own request and never passes an ownership gate", async () => {
    const { composed, press } = world();
    await press("POST", LAND, {});
    const same = new Headers({ ...AGENT, ...provenTurnHeaders(ASKED_IN) });
    await expect(ensureMaintainer(composed, same)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(ensureOwner(composed, same)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});

test("secure: the press waits on a card in the action's own words, and goes ahead on the yes", async () => {
    const { press, done } = world({ guardrails: { posture: "secure" } });
    const pressing = press("POST", LAND, {}, { ...AGENT, ...provenTurnHeaders(ASKED_IN), [MANAGE_WHY_HEADER]: encodeURIComponent("the fix is ready, and tested") });
    await waitFor(() => expect(harness.raised()).toHaveLength(1));
    expect(harness.raised()[0]).toMatchObject({ kind: "permission", toolName: "manage.agents.land", description: expect.stringContaining("The agent's case: the fix is ready, and tested") });
    expect(done).toEqual([]);
    const [need] = await harness.all();
    await harness.approve(need!.id);
    expect((await pressing).status).toBe(200);
    expect(done).toHaveLength(1);
});

test("a no leaves it undone and says so", async () => {
    const { press, done } = world({ guardrails: { posture: "secure" } });
    const pressing = press("POST", LAND, {});
    await waitFor(() => expect(harness.raised()).toHaveLength(1));
    const [need] = await harness.all();
    await harness.decline(need!.id, "not before the release");
    const answered = await pressing;
    expect(answered.status).toBe(403);
    expect(answered.text).toContain("not before the release");
    expect(done).toEqual([]);
});

test("never: refused outright, with no card", async () => {
    const { press, done } = world({ guardrails: { posture: "comfort", useCases: { "sandbox.manage": "never" } } });
    expect((await press("POST", LAND, {})).status).toBe(403);
    expect(done).toEqual([]);
    expect(harness.raised()).toEqual([]);
});

test("an action that asks each time asks on comfort, and no standing yes answers it", async () => {
    const { press, done } = world();
    harness.stands = "mark";
    const pressing = press("DELETE", "/system/hosts/marta");
    await waitFor(() => expect(harness.raised()).toHaveLength(1));
    expect(done).toEqual([]);
    const [need] = await harness.all();
    await harness.approve(need!.id);
    expect((await pressing).status).toBe(200);
});

test("an effect that outlives the turn waits for a person once the turn has read outside content; a plain press does not", async () => {
    publishTurnTaint(ASKED_IN, createTurnTaint("a page fetched from example.com"));
    const { press, done } = world();
    expect((await press("POST", LAND, {})).status).toBe(200);
    const queued = await press("POST", "/system/runners/pair?id=build1");
    expect(queued.status).toBe(409);
    expect(queued.text).toContain("queued_for_owner");
    expect(done.map(({ path }) => path)).toEqual([LAND]);
    expect(await harness.all()).toHaveLength(1);
    publishTurnTaint(ASKED_IN, NO_TAINT);
});

test("a person who could not press it does not get it pressed by their agent: it goes to someone who may", async () => {
    const { press, done } = world({ people: [COLLABORATOR], members: [{ email: COLLABORATOR, tier: "collaborator" }] });
    const pressing = press("POST", "/system/storage/scan", {});
    await waitFor(() => expect(harness.raised()).toHaveLength(1));
    const [need] = await harness.all();
    const card = harness.raised()[0] as Extract<GateCard, { kind: "permission" }>;
    const yes: AgentReply = { kind: "permission", requestId: card.requestId, decision: "once" };
    expect(await harness.reply(yes, { email: COLLABORATOR, tier: "collaborator" })).toHaveProperty("refused");
    expect(done).toEqual([]);
    await harness.approve(need!.id);
    expect((await pressing).status).toBe(200);
});

test("a call that proves no turn, or names none, does nothing", async () => {
    const { press, done } = world();
    expect((await press("POST", LAND, {}, { ...AGENT, "x-intentic-conversation": ASKED_IN, "x-intentic-turn-proof": "made-up" })).status).toBe(403);
    expect((await press("POST", LAND, {}, AGENT)).status).not.toBe(200);
    expect(done).toEqual([]);
});

test("a path written another way is the same action, not a way past the gate", async () => {
    const { press, done } = world({ guardrails: { posture: "comfort", useCases: { "sandbox.manage": "never" } } });
    expect((await press("POST", `${LAND}/`, {})).status).toBe(403);
    expect((await press("POST", `/agents/${encodeURIComponent(ASKED_IN)}/land?x=1`, {})).status).toBe(403);
    expect(done).toEqual([]);
});

test("inputs the action does not take are refused before anyone is asked", async () => {
    const { press, done } = world({ guardrails: { posture: "secure" } });
    expect((await press("POST", "/automations/a1/enabled", { enabled: "perhaps" })).status).toBe(400);
    expect((await press("POST", LAND, ["not", "an", "object"])).status).toBe(400);
    expect(done).toEqual([]);
    expect(harness.raised()).toEqual([]);
});

test("a conversation its people may not all open is not pressed on", async () => {
    const { press, done } = world({
        people: [COLLABORATOR],
        members: [{ email: COLLABORATOR, tier: "collaborator" }],
        conversations: { "ada-private": { identity: { startedBy: OWNER, people: [OWNER] }, seal: { since: 0, readers: [{ email: OWNER }] } } },
    });
    const refused = await press("POST", "/agents/ada-private/land", {});
    expect(refused.status).toBe(403);
    expect(refused.text).toContain("ada-private");
    expect(done).toEqual([]);
    expect(harness.raised()).toEqual([]);
});

test("on a runner, and in a role managing is left out of, it is refused in words that say why", async () => {
    const parented = world({ over: { runnerParent: { current: {} } as Services["runnerParent"] } });
    expect((await parented.press("POST", LAND, {})).text).toContain("runner");
    const { composed, press, done } = world();
    recordTurnStanding(composed.conversations, ASKED_IN, unstubbed<TurnStanding>("standing", { powers: unstubbed<TurnStanding["powers"]>("powers", { sandbox: false }) }));
    expect((await press("POST", LAND, {})).text).toContain("role");
    expect([...parented.done, ...done]).toEqual([]);
});

// Moving a chat off its runner (2026-12-28): the one press whose case is on the chat for good, and the one a turn on a
// runner may make, of its own chat.
const MOVE = "/agents/placed/move-here";
const saying = (why: string) => ({ ...AGENT, ...provenTurnHeaders(ASKED_IN), [MANAGE_WHY_HEADER]: encodeURIComponent(why) });
const placedOn = (capabilities: readonly string[]): World => ({
    conversations: {
        placed: { placement: { kind: "worktree", branch: "agent/placed", repos: [], runner: "omen" }, totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 3, toolUses: 0, subagents: 0 } },
    },
    over: { runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { state: () => ({ online: true, announced: { version: "1.431.0", image: "dev", capabilities: [...capabilities] } }) }) },
});

test("a chat is moved off its runner only with a case, which its handler is handed", async () => {
    const { press, done } = world(placedOn(RUNNER_CAPABILITIES));
    const bare = await press("POST", MOVE);
    expect(bare.status).toBe(400);
    expect(bare.text).toContain("--why");
    expect(done).toEqual([]);
    expect((await press("POST", MOVE, undefined, saying("it drives marta"))).status).toBe(200);
    expect(done).toEqual([{ path: MOVE, body: undefined, as: { conversationId: ASKED_IN, why: "it drives marta" } }]);
    expect(harness.raised()).toEqual([]);
});

test("a move that would leave work on an older runner waits for a person on comfort, who is told what stays", async () => {
    const { press, done } = world(placedOn([]));
    const pressing = press("POST", MOVE, undefined, saying("it drives marta"));
    await waitFor(() => expect(harness.raised()).toHaveLength(1));
    expect(harness.raised()[0]).toMatchObject({ kind: "permission", description: expect.stringContaining("it stays on the runner") });
    expect(harness.raised()[0]).toMatchObject({ description: expect.stringContaining("The agent's case: it drives marta") });
    expect(done).toEqual([]);
    const [need] = await harness.all();
    await harness.approve(need!.id);
    expect((await pressing).status).toBe(200);
});

test("on a runner, a turn's ask to move its own chat goes to the sandbox it runs for, with its case and what it had read", async () => {
    const asked: unknown[] = [];
    const answers = [{ kind: "answered" as const, status: 200, body: JSON.stringify({ ok: true, message: "Booked." }) }, { kind: "no-door" as const, status: 404 }];
    const fleet = async (rest: string, conversationId: string, _signal: unknown, write: { body: string; senderTurn?: string }) => {
        asked.push([rest, conversationId, JSON.parse(write.body), write.senderTurn]);
        return answers.shift();
    };
    const { press, done } = world({ over: { runnerParent: { current: { fleet } } as unknown as Services["runnerParent"] } });
    const own = `/agents/${ASKED_IN}/move-here`;
    expect((await press("POST", own)).text).toContain("--why");
    expect(asked).toEqual([]);
    const booked = await press("POST", own, undefined, saying("it drives marta"));
    expect(booked).toMatchObject({ status: 200, text: expect.stringContaining("Booked.") });
    expect(asked).toEqual([["/move-here", ASKED_IN, { why: "it drives marta" }, encodeURIComponent("{}")]]);
    // An older sandbox has no such door, and any other chat is not this turn's to move.
    expect((await press("POST", own, undefined, saying("it drives marta"))).text).toContain("older build");
    expect((await press("POST", MOVE, undefined, saying("it drives marta"))).text).toContain("manage agents.moveHere id=self");
    expect(asked).toHaveLength(2);
    expect(done).toEqual([]);
});

test("the sandbox answers that ask by the owner's guardrails, and hands on what the turn had read, or that it cannot see it", async () => {
    const ask = { conversationId: ASKED_IN, why: "it drives marta", signal: new AbortController().signal };
    const read = { source: "a page fetched from example.com" };
    const { composed } = world();
    expect(await mayLeaveRunner(composed, { ...ask, turn: read }, harness.deps)).toEqual({ why: ask.why, ...read });
    expect(await mayLeaveRunner(composed, { ...ask, turn: { source: undefined } }, harness.deps)).toEqual({ why: ask.why, source: undefined });
    expect(await mayLeaveRunner(composed, { ...ask, turn: undefined }, harness.deps)).toEqual({ why: ask.why, source: expect.stringContaining("cannot see") });
    const never = world({ guardrails: { posture: "comfort", useCases: { "sandbox.manage": "never" } } });
    expect(await mayLeaveRunner(never.composed, { ...ask, turn: read }, harness.deps)).toMatchObject({ status: 403 });
});

test("everything but an agent's press on one of these passes untouched", async () => {
    const { press } = world({ guardrails: { posture: "comfort", useCases: { "sandbox.manage": "never" } } });
    // The handler's own gate refuses these two, not this one: no card, no guardrail.
    expect((await press("POST", LAND, {}, { authorization: "Bearer someone", "content-type": "application/json" })).text).toBe(JSON.stringify({ code: "UNAUTHORIZED" }));
    expect((await press("PUT", "/guardrails/rule", {})).text).toBe(JSON.stringify({ code: "UNAUTHORIZED" }));
});

test("a press is on the audit trail as the agent's, with who allowed it, and a refused one as refused", async () => {
    const { press, recorded } = world();
    await press("POST", LAND, {});
    await world({ guardrails: { posture: "comfort", useCases: { "sandbox.manage": "never" } } }).press("POST", LAND, {});
    expect(recorded).toEqual([{ actor: { kind: "agent", conversationId: ASKED_IN }, action: "agent.press", target: ASKED_IN, details: { pressed: "agents.land", allowedBy: "guardrails" } }]);
});
