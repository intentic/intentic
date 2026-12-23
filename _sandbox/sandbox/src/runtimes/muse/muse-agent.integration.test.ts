import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { requires } from "@intentic/testing/requires";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, MuseCredential } from "../../agent/providers/agent-request.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createMuseAgent } from "./muse-agent.js";
import { museCli } from "./muse-cli.js";
import { spawnMuseHost } from "./muse-host.js";

// The real `muse serve`, where this machine has one (the engine store or PATH): one whole turn over the Muse Session
// Protocol on Muse's own offline `echo` provider, so no key and no network. Skipped where Muse Code is not installed.

const binary = await museCli();
const muse = requires(binary !== undefined, "Muse Code installed", { absentOnCi: "a sandbox installs a vendor's CLI at its first sign-in, and no CI job signs in" });

test.skipIf(!muse.runs)(muse.title("a turn runs end to end on the real Muse Code host"), async () => {
    const home = mkdtempSync(join(tmpdir(), "muse-home-"));
    const workspace = mkdtempSync(join(tmpdir(), "muse-ws-"));
    const spawn = spawnMuseHost();
    const agent = createMuseAgent({
        binary: async () => binary,
        // Muse's offline provider answers `echo: <prompt>`; an ephemeral host keeps nothing in the throwaway home.
        open: (launch) => spawn({ ...launch, args: [...launch.args, "--provider", "echo", "--no-session-log"], env: { ...launch.env, HOME: home } }),
    });
    const request: AgentRequest<MuseCredential> = {
        execution: unstubbed("execution", {}),
        spec: { prompt: "hello muse", cwd: workspace },
        policy: { permissionMode: "bypassPermissions" },
        tools: {},
        credential: { kind: "muse", apiKey: "unused-by-echo" },
        hooks: { cards: parkedCards(memoryFleet().conversations) },
        signal: new AbortController().signal,
    };
    const events: AgentEvent[] = [];
    for await (const event of agent(request)) {
        events.push(event);
    }
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(events[0]).toMatchObject({ kind: "session", sessionId: expect.any(String) });
    expect(
        events
            .filter((event) => event.kind === "delta")
            .map((event) => event.text)
            .join(""),
    ).toBe("echo: hello muse");
    expect(events.at(-1)).toEqual({ kind: "done" });
}, 60_000);

// Meta sends the plan's figures as an event of their own inside a model answer's stream, and the shape below is the one
// Muse Code takes (1.5.4: without the tier it is dropped). A local server stands in for Meta, so what this checks is
// Muse Code passing it on, and the turn hearing it though Muse says it only once the turn has ended.
test.skipIf(!muse.runs)(muse.title("the allowance a model answer carries reaches the turn"), async () => {
    const now = Math.floor(Date.now() / 1000);
    const windowReset = now + 2 * 3_600;
    const weekReset = now + 3 * 86_400;
    const answered = {
        id: "resp_1",
        object: "response",
        status: "completed",
        model: "muse-local",
        output: [{ type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "hi", annotations: [] }] }],
        usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
    };
    const stream = [
        { type: "response.created", response: { ...answered, status: "in_progress", output: [] } },
        {
            type: "response.subscription_usage",
            subscription: { tier: "plus", window: { used_percent: 34, window_duration_mins: 300, resets_at: windowReset }, weekly: { used_percent: 61, resets_at: weekReset } },
        },
        { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } },
        { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "hi" },
        { type: "response.output_item.done", output_index: 0, item: answered.output[0] },
        { type: "response.completed", response: answered },
    ];
    const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => {
            const body = stream.map((event, sequence) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number: sequence })}\n\n`).join("");
            return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
    });
    const home = mkdtempSync(join(tmpdir(), "muse-home-"));
    const spawn = spawnMuseHost();
    const agent = createMuseAgent({
        binary: async () => binary,
        open: (launch) => spawn({ ...launch, args: [...launch.args, "--no-session-log"], env: { ...launch.env, HOME: home } }),
    });
    const events: AgentEvent[] = [];
    try {
        for await (const event of agent({
            execution: unstubbed("execution", {}),
            spec: { prompt: "hello muse", cwd: mkdtempSync(join(tmpdir(), "muse-ws-")) },
            policy: { permissionMode: "bypassPermissions" },
            tools: {},
            credential: { kind: "muse", apiKey: "local", endpoint: { baseUrl: `http://127.0.0.1:${String(server.port)}/v1`, model: "muse-local" } },
            hooks: { cards: parkedCards(memoryFleet().conversations) },
            signal: new AbortController().signal,
        })) {
            events.push(event);
        }
    } finally {
        await server.stop(true);
    }
    expect(events.filter((event) => event.kind === "error")).toEqual([]);
    expect(events.findLast((event) => event.kind === "allowance_usage")).toMatchObject({
        groups: [
            {
                id: "plan",
                windows: [
                    { id: "plan:7d", utilization: 61, resetsAt: weekReset },
                    { id: "plan:5h", utilization: 34, resetsAt: windowReset, periodSeconds: 18_000 },
                ],
            },
        ],
    });
});
