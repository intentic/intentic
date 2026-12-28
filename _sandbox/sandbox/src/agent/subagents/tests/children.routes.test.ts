import { unstubbed } from "@intentic/testing";
import { Hono } from "hono";
import { rmSync } from "node:fs";
import { z } from "zod";
import type { AppEnv } from "../../../app-env.js";
import type { Services } from "../../../composition.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { serveRawRoutes } from "../../../http/raw-route-server.js";
import type { ParentSubagentAnswer, ParentSubagentCall, ToolArgs } from "../../../runners/fleet/parent-subagents.js";
import { CONVERSATION_HEADER, TURN_PROOF_HEADER, turnProof } from "../../../seams/workload-stamp.js";
import { armSupervisor, type ChildSupervisor } from "../children.js";
import { childrenRawRoutes } from "../children.routes.js";
import { openBackgroundJob } from "../../tools/jobs/background-jobs.js";

// The shell's door onto the child-agent engine: who it takes a call from, what it hands the supervisor, and, on a runner,
// that it hands it to the parent.

const PARENT = "conv-1";
const stamped = { [CONVERSATION_HEADER]: PARENT, [TURN_PROOF_HEADER]: turnProof(PARENT) };

const SaidSchema = z.record(z.string(), z.unknown());

// `parent` stands this daemon in for a runner's: its parent's door, answering each move.
const door = ({ armed = true, parent }: { readonly armed?: boolean; readonly parent?: ParentSubagentCall } = {}) => {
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
        armSupervisor(
            actors,
            PARENT,
            unstubbed<ChildSupervisor>("supervisor", { spawn: taken("spawn"), send: taken("send"), answer: taken("answer"), cancel: taken("cancel"), delegate: taken("delegate"), pendingQuestion }),
        );
    }
    const services = unstubbed<Services>("services", {
        conversations: actors,
        config: unstubbed("config", { historyRoot: "/nowhere" }),
        logger: unstubbed("logger", { warn: () => undefined }),
        agentWorktrees: unstubbed("agentWorktrees", { conversationDir: () => "/nowhere" }),
        linkedChildren: unstubbed("linkedChildren", { owns: () => false }),
        runnerParent: parent === undefined ? {} : { current: unstubbed("parent", { subagents: parent }) },
    });
    const app = serveRawRoutes(new Hono<AppEnv>(), childrenRawRoutes(services));
    const ask = async (path: string, body: unknown, headers: Record<string, string> = stamped): Promise<{ readonly status: number; readonly said: Record<string, unknown> }> => {
        const answer = await app.request(`/children/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
        return { status: answer.status, said: SaidSchema.parse(await answer.json()) };
    };
    const post = async (path: string, body: unknown, headers?: Record<string, string>): Promise<number> => (await ask(path, body, headers)).status;
    return { calls, ask, post, actors };
};

const SPAWN = { prompt: "Port it", provider: "claude", model: "claude-sonnet-4-6" };

// Every turn presents the same agent token, so a bare name once let one conversation spawn, steer and cancel as another.
test("takes a move only from the turn it is named by, with that turn's proof, on a conversation that may supervise", async () => {
    const { calls, post } = door();
    expect(await post("cancel", { child: "sub-1" }, { [CONVERSATION_HEADER]: PARENT })).toBe(403);
    expect(await post("cancel", { child: "sub-1" }, { [CONVERSATION_HEADER]: PARENT, [TURN_PROOF_HEADER]: turnProof("conv-2") })).toBe(403);
    expect(await post("spawn", SPAWN, {})).toBe(400);
    expect(calls).toEqual([]);
    expect(await door({ armed: false }).post("spawn", SPAWN)).toBe(403);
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

test("cancel stops what it names: a subagent, or a background command by its ID", async () => {
    const { calls, ask, actors } = door();
    const job = openBackgroundJob({ conversationId: PARENT, profile: {}, conversations: actors }, { command: "pnpm dev", session: "agent-s", toolUseId: "tu-dev" });
    try {
        expect(await ask("cancel", { child: job?.id })).toMatchObject({ status: 200, said: { ok: true, outcome: "stopped" } });
        expect(calls).toEqual([]);
    } finally {
        rmSync(job?.dir ?? "/nowhere", { recursive: true, force: true });
    }
});

/* The shell had a door of its own onto the child engine until 2026-12-28, and on a runner that engine is the runner's:
   `agents spawn` there started a child nobody at the parent saw, while the `spawn` tool beside it started the parent's. */
describe("a shell of a turn the parent placed on this runner", () => {
    const answering = (answer: (tool: string) => ParentSubagentAnswer) => {
        const asked: { readonly tool: string; readonly args: ToolArgs; readonly conversation: string; readonly callId: string | undefined }[] = [];
        const parent: ParentSubagentCall = async (tool, args, conversation, { callId }) => {
            asked.push({ tool, args, conversation, callId });
            return answer(tool);
        };
        return { asked, parent };
    };
    const saying = (said: object): ParentSubagentAnswer => ({ kind: "answered", result: { content: [{ type: "text", text: JSON.stringify(said) }] } });

    test("makes each move at the parent, under the key its retries carry, and starts nothing here", async () => {
        const { asked, parent } = answering((tool) => saying(tool === "spawn" || tool === "delegate" ? { ok: true, child: "sub-at-parent" } : { ok: true }));
        const { calls, ask } = door({ parent });
        expect(await ask("spawn", SPAWN, { ...stamped, "idempotency-key": "key-1" })).toMatchObject({ status: 200, said: { ok: true, id: "sub-at-parent" } });
        expect(await ask("delegate", { to: "ops", task: "Count incidents." })).toMatchObject({ status: 200, said: { ok: true, id: "sub-at-parent" } });
        expect(await ask("send", { child: "sub-at-parent", message: "Go on" })).toMatchObject({ status: 200 });
        expect(await ask("cancel", { child: "sub-at-parent" })).toMatchObject({ status: 200 });
        expect(asked).toMatchObject([
            { tool: "spawn", args: SPAWN, conversation: PARENT, callId: "key-1" },
            // Whose contact is meant is the shell's word, which the tool's default is not.
            { tool: "delegate", args: { to: "ops", task: "Count incidents.", via: "sandbox" }, conversation: PARENT },
            { tool: "send", args: { child: "sub-at-parent", message: "Go on" }, conversation: PARENT },
            { tool: "cancel", args: { child: "sub-at-parent" }, conversation: PARENT },
        ]);
        expect(calls).toEqual([]);
    });

    test("says a parent out of reach is, and does nothing here in its place", async () => {
        const { parent } = answering(() => ({ kind: "unreachable", message: "connection refused" }));
        const { calls, ask } = door({ parent });
        expect(await ask("spawn", SPAWN)).toMatchObject({ status: 502, said: { ok: false, outcome: "unreachable" } });
        expect(calls).toEqual([]);
    });

    test("is served here where the conversation is this runner's own, or its parent too old for the door", async () => {
        for (const kind of ["not-placed", "no-door"] as const) {
            const { parent } = answering(() => (kind === "no-door" ? { kind, status: 404 } : { kind }));
            const { calls, post } = door({ parent });
            expect(await post("cancel", { child: "sub-1" })).toBe(200);
            expect(calls).toEqual([["cancel", "sub-1"]]);
        }
    });
});
