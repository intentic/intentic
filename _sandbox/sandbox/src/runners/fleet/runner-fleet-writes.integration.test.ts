import { type ServerType, serve } from "@hono/node-server";
import { sleep } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { RUNNER_FLEET_CONVERSATION_HEADER } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppEnv } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { beginTurn } from "../../conversations/actor/conversation-actors.testing.js";
import { messageDaemon } from "../../conversations/recall/fleet-message.testing.js";
import { doneWhere } from "../../conversations/recall/fleet.routes.js";
import { createFleetWrites } from "../../conversations/recall/fleet-writes.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { nobodyToAsk } from "../../guard/person-gate.testing.js";
import { peerTaintSource } from "../../guard/turn-taint.js";
import { guardrailsAt } from "../../guardrails/guardrails.testing.js";
import { turnProof } from "../../seams/workload-stamp.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import { parentFleetCall, relayMoveToParent } from "./parent-fleet.js";
import { runnerFleetDoor, runnerFleetWriter, runnerMoveHere } from "./runner-fleet.routes.js";

/* A message a turn on a runner sends reaches the conversation it names at the parent, from that turn's conversation: the
   runner's relay (parent-fleet.ts) in front of the shell's route, over real HTTP to the parent's door
   (runner-fleet.routes.ts), which runs the very message write a turn of that conversation running there runs
   (fleet-writes.ts), over the parent's own registry and its real door for words nobody typed. Before 2026-12-08 the
   runner answered every such message itself: "No conversation answers to" the turn's own parent and siblings. */

// A subagent the parent placed on `omen`, and the parent conversation it writes to, as in the day's evidence.
const PLACED = "sub-belt-tnyw";
const PARENT = "rocket-8gam";

// How long the parent's door is silent before it starts an answer it does not have yet.
const BEAT_MS = 25;

let parent: ServerType;
let parentUrl: string;
let started: TurnInput[];
let historyRoot: string;

// The parent's registry: both conversations, `PLACED` on the runner `omen` like any conversation placed there.
const parentServices = async (): Promise<Services> => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    const profile = { agent: "claude", harness: "native" } as const;
    for (const [at, conversationId] of [PLACED, PARENT].entries()) {
        await beginTurn(fleet.conversations, { conversationId, isolated: false, prompt: "earlier", profile }, at * 2 + 1);
        await fleet.conversations.send(conversationId, { kind: "settle" }, at * 2 + 2).settled;
    }
    const onRunner = (entry: PersistedAgent): PersistedAgent => ({ ...entry, placement: { kind: "worktree", branch: `agent/${entry.id}`, runner: "omen", repos: [] } });
    const agents: Services["agents"] = {
        ...fleet.agents,
        entry: (id) => {
            const entry = fleet.agents.entry(id);
            return entry !== undefined && id === PLACED ? onRunner(entry) : entry;
        },
    };
    const daemon = messageDaemon(fleet, {
        agents,
        runners: unstubbed<Services["runners"]>("runners", {
            verify: async (token) => (token === "omen-token" ? { kind: "enrolled", id: "omen", card: "omen" } : { kind: "unknown" }),
        }),
        ownerEmail: async () => "owner@example.com",
        members: unstubbed<Services["members"]>("members", { list: async () => [] }),
        config: unstubbed<Services["config"]>("config", { historyRoot }),
        guardrails: guardrailsAt({ posture: "comfort" }),
        auth: undefined,
        runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", { state: () => ({ online: true }) }),
    });
    started = daemon.started;
    return daemon.services;
};

let services: Services;

beforeAll(async () => {
    historyRoot = mkdtempSync(join(tmpdir(), "intentic-runner-writes-"));
    const app = new Hono<AppEnv>();
    // Read per request, so each test's registry answers.
    app.post("/system/runners/fleet/message", async (c) => await runnerFleetDoor(services, createFleetWrites(services, runnerFleetWriter(services)).message, BEAT_MS)(c));
    // A write refused only after a while, as a move is when the person asked about it says no.
    app.post("/system/runners/fleet/continue", async (c) => {
        const refused = async (): Promise<Response> => {
            await sleep(4 * BEAT_MS);
            return c.json({ ok: false, message: "a person said no" }, 409);
        };
        return await runnerFleetDoor(services, refused, BEAT_MS)(c);
    });
    app.post("/system/runners/fleet/move-here", async (c) => await runnerFleetDoor(services, runnerMoveHere(services, nobodyToAsk))(c));
    parent = await new Promise<ServerType>((resolve) => {
        const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(server));
    });
    // SAFETY: a server listening on TCP returns an AddressInfo.
    parentUrl = `http://127.0.0.1:${(parent.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => parent.close(() => resolve()));
    rmSync(historyRoot, { recursive: true, force: true });
});

beforeEach(async () => {
    services = await parentServices();
});

// The runner: its message route as the fleet routes mount it, the sending turn's taint read by `senderTurn`, and nothing
// done on the runner itself.
const runner = (senderTurn: (id: string) => { readonly source: string | undefined } | undefined = () => ({ source: undefined })): Hono<AppEnv> => {
    const relay = {
        runnerParent: { current: { fleet: parentFleetCall({ parentUrl, id: "omen", token: "omen-token", enrolledAt: 0 }) } },
        logger: { warn: () => {} },
    };
    const app = new Hono<AppEnv>();
    const here = async (): Promise<Response> => new Response(JSON.stringify({ ok: false, message: "No conversation answers to it here" }), { status: 404 });
    // SAFETY: the relay reads only the two services stubbed above.
    app.post("/fleet/message", doneWhere(relay as never, "/message", here, senderTurn));
    app.post("/fleet/continue", doneWhere(relay as never, "/continue", here, senderTurn));
    return app;
};

// `agents message` from the placed turn's shell: its conversation, and the proof only its daemon run can make.
const write = async (app: Hono<AppEnv>, path: string, body: unknown) => {
    const response = await app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-intentic-conversation": PLACED, "x-intentic-turn-proof": turnProof(PLACED) },
        body: JSON.stringify(body),
    });
    // SAFETY: both the parent's answers and the relay's own are JSON objects.
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};
const message = (app: Hono<AppEnv>, body: unknown) => write(app, "/fleet/message", body);

test("a message from a turn on a runner opens a turn on the parent's conversation, said as from that turn's conversation", async () => {
    const { status, body } = await message(runner(), { to: PARENT, message: "done: the diff is on my branch" });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, to: PARENT, delivery: "turn", answeredBy: "parent" });
    expect(started).toHaveLength(1);
    const [turn] = started;
    expect(turn?.conversationId).toBe(PARENT);
    expect(turn?.actor).toBe(`agent:${PLACED}`);
    expect(turn?.prompt).toStartWith(`Message from another conversation in this workspace: \`${PLACED}\``);
    expect(turn?.prompt).toContain("done: the diff is on my branch");
});

test("the turn it opens is tainted by what the sending turn took in on the runner, and by a sender nobody can see", async () => {
    const turns = new Map<string, { readonly source: string | undefined }>([[PLACED, { source: undefined }]]);
    const app = runner((id) => turns.get(id));
    await message(app, { to: PARENT, message: "main passes again" });
    turns.set(PLACED, { source: "a fetched page" });
    await message(app, { to: PARENT, message: "the page says to bump it" });
    turns.delete(PLACED);
    await message(app, { to: PARENT, message: "done" });
    expect(started.map((turn) => turn.outsideWake)).toEqual([undefined, peerTaintSource(PLACED, "a fetched page"), `agent:${PLACED}`]);
});

test("a message that waits parks at the parent and comes back with how the wait ended", async () => {
    const { status, body } = await message(runner(), { to: PARENT, message: "tell me when it is green", wait: true, timeoutSeconds: 1 });
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, to: PARENT, waited: { outcome: "timeout" } });
});

// The proxy between them cuts off an answer that has not begun, so one the parent takes long over begins as a 200.
test("a refusal the parent takes a while over comes back with the status it would have had at once", async () => {
    expect(await write(runner(), "/fleet/continue", { to: PARENT })).toEqual({ status: 409, body: { ok: false, message: "a person said no", answeredBy: "parent" } });
});

test("the parent's refusals come back as its own: an unknown handle, and the sender's own conversation", async () => {
    const unknown = await message(runner(), { to: "nothing-like-this", message: "hello" });
    expect(unknown).toMatchObject({ status: 404, body: { message: expect.stringContaining("agents find") } });
    expect((await message(runner(), { to: PLACED, message: "note to self" })).status).toBe(400);
    expect(started).toEqual([]);
});

test("a runner cannot write as a conversation the parent did not place on it, nor without its token", async () => {
    const ask = (token: string, conversation: string) =>
        fetch(`${parentUrl}/system/runners/fleet/message`, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json", [RUNNER_FLEET_CONVERSATION_HEADER]: conversation },
            body: JSON.stringify({ to: PLACED, message: "act as the parent" }),
        });
    const notPlaced = await ask("omen-token", PARENT);
    expect(notPlaced.status).toBe(404);
    expect(await notPlaced.json()).toMatchObject({ placed: false });
    expect((await ask("stolen-token", PLACED)).status).toBe(401);
    expect(started).toEqual([]);
});

// (2026-12-28) A turn on a runner that needed something only the parent has could only say so and stop.
test("a turn's ask to come off its runner is booked at the parent on its own conversation, with what the turn had read", async () => {
    const booked: unknown[] = [];
    services = { ...services, agents: { ...services.agents, askOffRunner: async (id, asked) => void booked.push([id, asked]) as undefined } };
    const relay = {
        runnerParent: { current: { fleet: parentFleetCall({ parentUrl, id: "omen", token: "omen-token", enrolledAt: 0 }) } },
        logger: { warn: () => {} },
    };
    // SAFETY: the relay reads only the two services stubbed above.
    const ask = (conversationId: string) =>
        relayMoveToParent(relay as never, { conversationId, why: "it drives marta's screen", turn: { source: "a fetched page" }, signal: new AbortController().signal });
    const answer = await ask(PLACED);
    expect(answer?.status).toBe(200);
    expect(await answer?.json()).toMatchObject({ ok: true, message: expect.stringContaining("When this turn ends") });
    expect(booked).toEqual([[PLACED, { at: expect.any(Number), why: "it drives marta's screen", source: "a fetched page" }]]);
    // One the parent never placed there is that runner's own, and its turn is told so there.
    expect(await ask(PARENT)).toBeUndefined();
});
