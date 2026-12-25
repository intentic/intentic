import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import type { AppEnv } from "../../../app-env.js";
import type { Services } from "../../../composition.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { serveRawRoutes } from "../../../http/raw-route-server.js";
import { CONVERSATION_HEADER, TURN_PROOF_HEADER, turnProof } from "../../../seams/workload-stamp.js";
import { armSupervisor, type ChildSupervisor } from "../children.js";
import { childrenRawRoutes } from "../children.routes.js";

// The shell's door onto the child-agent engine: who it takes a call from, and what it hands the supervisor.

const PARENT = "conv-1";
const stamped = { [CONVERSATION_HEADER]: PARENT, [TURN_PROOF_HEADER]: turnProof(PARENT) };

const door = (armed = true) => {
    const actors = memoryFleet().conversations;
    const calls: unknown[][] = [];
    const taken =
        (name: string) =>
        async (...args: unknown[]): Promise<{ readonly ok: true; readonly id: string }> => {
            calls.push([name, ...args]);
            return { ok: true, id: "sub-1" };
        };
    if (armed) {
        const pendingQuestion = (): ReturnType<ChildSupervisor["pendingQuestion"]> => ({ kind: "question", requestId: "q1", questions: [{ question: "Which port?", header: "Port", options: [], multiSelect: false }] });
        armSupervisor(actors, PARENT, unstubbed<ChildSupervisor>("supervisor", { spawn: taken("spawn"), send: taken("send"), answer: taken("answer"), cancel: taken("cancel"), pendingQuestion }));
    }
    const services = unstubbed<Services>("services", { conversations: actors, config: unstubbed("config", { historyRoot: "/nowhere" }), logger: unstubbed("logger", {}) });
    const app = serveRawRoutes(new Hono<AppEnv>(), childrenRawRoutes(services));
    const post = async (path: string, body: unknown, headers: Record<string, string> = stamped): Promise<number> =>
        (await app.request(`/children/${path}`, { method: "POST", headers, body: JSON.stringify(body) })).status;
    return { calls, post };
};

const SPAWN = { prompt: "Port it", provider: "claude", model: "claude-sonnet-4-6" };

// Every turn presents the same agent token, so a bare name once let one conversation spawn, steer and cancel as another.
test("takes a move only from the turn it is named by, with that turn's proof, on a conversation that may supervise", async () => {
    const { calls, post } = door();
    expect(await post("cancel", { child: "sub-1" }, { [CONVERSATION_HEADER]: PARENT })).toBe(403);
    expect(await post("cancel", { child: "sub-1" }, { [CONVERSATION_HEADER]: PARENT, [TURN_PROOF_HEADER]: turnProof("conv-2") })).toBe(403);
    expect(await post("spawn", SPAWN, {})).toBe(400);
    expect(calls).toEqual([]);
    expect(await door(false).post("spawn", SPAWN)).toBe(403);
    expect(await post("cancel", { child: "sub-1" })).toBe(200);
    expect(calls).toEqual([["cancel", "sub-1"]]);
});

test("hands the supervisor what the body names, and refuses half a move rather than sending it unmoved", async () => {
    const { calls, post } = door();
    expect(await post("spawn", { ...SPAWN, on: "here", after: ["sub-0"] })).toBe(200);
    expect(await post("send", { child: "sub-1", message: "Go on", provider: "codex" })).toBe(400);
    expect(await post("send", { child: "sub-1", message: "Go on", provider: "codex", model: "gpt-5.5" })).toBe(200);
    // A bare text answers the question the child is parked on.
    expect(await post("answer", { child: "sub-1", text: "8080" })).toBe(200);
    expect(await post("cancel", { id: "sub-1" })).toBe(400);
    expect(calls).toEqual([
        ["spawn", { ...SPAWN, on: "here", after: ["sub-0"] }],
        ["send", "sub-1", "Go on", { provider: "codex", model: "gpt-5.5" }],
        ["answer", "sub-1", { "Which port?": ["8080"] }],
    ]);
});
