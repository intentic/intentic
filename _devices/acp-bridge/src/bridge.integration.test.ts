import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client, methods, PROTOCOL_VERSION, type RequestPermissionRequest, type RequestPermissionResponse, type SessionNotification } from "@agentclientprotocol/sdk/unstable";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { fakeDaemon } from "./__fixtures__/fake-daemon.js";
import { bridgeAgentApp } from "./bridge.js";
import type { BridgeConfig } from "./config.js";

/* The bridge under test is the real agent() app driven through the SDK's in-process composition: real JSON-RPC routing. */

const CONFIG: BridgeConfig = { url: "https://sandbox.example", token: "ict_test", agent: "claude", model: undefined };

interface Harness {
    readonly updates: SessionNotification[];
    readonly daemon: ReturnType<typeof fakeDaemon>;
    readonly connect: () => ReturnType<ReturnType<typeof client>["connect"]>;
    // The next permission decision(s), consumed in order; default allow-first. Undefined answers as the editor's cancel.
    readonly permissionQueue: ((options: { optionId: string; name: string; kind: string }[]) => string | undefined)[];
    // Every request_permission the editor was shown, in order.
    readonly permissionRequests: RequestPermissionRequest[];
}

const harness = async (scenario: (prompt: string) => AgentEvent[]): Promise<Harness> => {
    const updates: SessionNotification[] = [];
    const daemon = fakeDaemon(scenario);
    const permissionQueue: Harness["permissionQueue"] = [];
    const permissionRequests: RequestPermissionRequest[] = [];
    const configDir = await mkdtemp(join(tmpdir(), "acp-bridge-"));
    const app = bridgeAgentApp({ config: CONFIG, clientFor: () => daemon.client, configDir });
    const connect = () =>
        client({ name: "editor" })
            .onRequest(methods.client.session.requestPermission, ({ params }): RequestPermissionResponse => {
                permissionRequests.push(params);
                const decide = permissionQueue.shift();
                const optionId = decide !== undefined ? decide(params.options) : (params.options[0]?.optionId ?? "");
                return optionId === undefined ? { outcome: { outcome: "cancelled" } } : { outcome: { outcome: "selected", optionId } };
            })
            .onNotification(methods.client.session.update, ({ params }) => {
                updates.push(params);
            })
            .connect(app);
    return { updates, daemon, connect, permissionQueue, permissionRequests };
};

// One fresh editor session, and a way to prompt in it.
const open = async (h: Harness) => {
    const conn = h.connect();
    await conn.agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION });
    const { sessionId } = await conn.agent.request(methods.agent.session.new, { cwd: "/home/me/mirror", mcpServers: [] });
    const say = (text: string) => conn.agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: "text", text }] });
    return { conn, sessionId, say };
};

test("a turn streams translated updates and the next prompt resumes the provider session it recorded", async () => {
    const h = await harness(() => [
        { kind: "session", sessionId: "provider-1" },
        { kind: "delta", text: "Hello" },
        { kind: "tool_call", id: "t1", name: "Edit", category: "edit", status: "completed", locations: [{ path: "src/a.ts" }] },
        { kind: "done" },
    ]);
    const { say } = await open(h);
    expect((await say("hi")).stopReason).toBe("end_turn");
    expect(h.updates.map((update) => update.update.sessionUpdate)).toEqual(["agent_message_chunk", "tool_call"]);
    await say("again");
    expect(h.daemon.turns.map((turn) => [turn.prompt, turn.sessionId, turn.permissionMode])).toEqual([
        ["hi", undefined, "bypassPermissions"],
        ["again", "provider-1", "bypassPermissions"],
    ]);
});

test("a plan is answered by the person's pick, and the turn goes on", async () => {
    const h = await harness(() => [{ kind: "plan", requestId: "d1", text: "1. do it" }, { kind: "delta", text: "executing" }, { kind: "done" }]);
    h.permissionQueue.push(
        () => "approve",
        () => "reject",
    );
    const { conn, sessionId, say } = await open(h);
    await conn.agent.request(methods.agent.session.setMode, { sessionId, modeId: "plan" });
    await say("plan me");
    await say("plan me");
    expect(h.daemon.turns[0]?.permissionMode).toBe("plan");
    expect(h.daemon.replies).toEqual([
        // No mode named: the daemon restores the posture the turn started in (this card has no room to ask).
        { kind: "plan", requestId: "d1", approve: true },
        { kind: "plan", requestId: "d1", approve: false, feedback: "Revise the plan." },
    ]);
    expect(h.updates.slice(0, 3).map((update) => update.update.sessionUpdate)).toEqual(["tool_call", "tool_call_update", "agent_message_chunk"]);
});

test("questions become one permission prompt each; a pick answers, a dismiss cancels", async () => {
    const question = { question: "Which db?", header: "Database", multiSelect: false, options: [{ label: "Postgres", description: "" }] };
    const h = await harness(() => [{ kind: "question", requestId: "q1", questions: [question] }, { kind: "done" }]);
    h.permissionQueue.push(
        () => "Postgres",
        () => "__dismiss",
    );
    const { say } = await open(h);
    await say("ask");
    await say("ask");
    expect(h.daemon.replies).toEqual([
        { kind: "question", requestId: "q1", answers: { "Which db?": ["Postgres"] } },
        { kind: "question", requestId: "q1", cancelled: true },
    ]);
});

test("a permission card shows the command it is about, and offers always only where the card names it", async () => {
    const h = await harness(() => [
        {
            kind: "permission",
            requestId: "p1",
            toolName: "Bash",
            title: "This command deletes a folder outside the workspace",
            explain: "Removes the build cache in /tmp.",
            program: { text: "rm -rf /tmp/build", language: "bash", truncated: false, spans: [{ start: 0, end: 6 }] },
            alwaysLabel: "Always: allow rm -rf under /tmp",
        },
        { kind: "done" },
    ]);
    h.permissionQueue.push(
        () => "once",
        () => "always",
    );
    const { say } = await open(h);
    await say("clean");
    await say("clean");
    expect(h.daemon.replies).toEqual([
        { kind: "permission", requestId: "p1", decision: "once" },
        { kind: "permission", requestId: "p1", decision: "always" },
    ]);
    // "Everything" has no counterpart in the editor and is never offered.
    expect(h.permissionRequests[0]?.options.map((option) => option.optionId)).toEqual(["once", "always", "deny"]);
    expect(h.updates[0]?.update).toMatchObject({
        kind: "execute",
        content: [{ content: { text: "Removes the build cache in /tmp.\n\n```bash\nrm -rf /tmp/build\n```" } }],
    });
});

test("without an always-label no always is offered, even one the editor claims; a rejection and a cancel both deny", async () => {
    const h = await harness(() => [{ kind: "permission", requestId: "p2", toolName: "Write", path: "src/a.ts" }, { kind: "done" }]);
    h.permissionQueue.push(
        () => "deny",
        () => undefined,
        () => "always",
    );
    const { say } = await open(h);
    await say("write");
    await say("write");
    await say("write");
    expect(h.permissionRequests[0]?.options.map((option) => option.optionId)).toEqual(["once", "deny"]);
    expect(h.daemon.replies).toEqual(Array.from({ length: 3 }, () => ({ kind: "permission", requestId: "p2", decision: "deny" })));
});

test("a browser hand-over has no ACP control: the editor is told once to answer it in the sandbox app", async () => {
    const h = await harness(() => [
        { kind: "browser_help", requestId: "b1", session: "s1", account: "github", message: "Solve the captcha on github.com." },
        { kind: "done" },
    ]);
    const { say } = await open(h);
    expect((await say("sign in")).stopReason).toBe("end_turn");
    expect(h.updates).toHaveLength(1);
    expect(JSON.stringify(h.updates)).toContain("Solve the captcha on github.com.");
    expect(h.permissionRequests).toEqual([]);
});

test("an error frame fails the prompt as a JSON-RPC error", async () => {
    const { say } = await open(await harness(() => [{ kind: "delta", text: "partial" }, { kind: "error", message: "model exploded" }, { kind: "done" }]));
    await expect(say("x")).rejects.toMatchObject({ data: { details: "model exploded" } });
});
