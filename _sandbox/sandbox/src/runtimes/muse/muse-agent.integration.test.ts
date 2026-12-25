import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { requires } from "@intentic/testing/requires";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { createMuseAgent } from "./muse-agent.js";
import { museCli } from "./muse-cli.js";
import { openMuseHost } from "./muse-host.js";

// The real `muse serve`, where this machine has one (the engine store or PATH): one whole turn over the Muse Session
// Protocol against a local server, so no key and no network. Skipped where Muse Code is not installed.

const binary = await museCli();
const muse = requires(binary !== undefined, "Muse Code installed", { absentOnCi: "a sandbox installs a vendor's CLI at its first sign-in, and no CI job signs in" });

// Meta sends the plan's figures as an event of their own inside a model answer's stream, and the shape below is the one
// Muse Code takes (1.5.4: without the tier it is dropped). A local server stands in for Meta, so what this checks is
// Muse Code passing it on, and the turn hearing it though Muse says it only once the turn has ended.
test.skipIf(!muse.runs)(muse.title("a turn runs end to end on the real host, and the allowance its model answer carries reaches it"), async () => {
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
    const agent = createMuseAgent({
        binary: async () => binary,
        open: (launch) => openMuseHost({ ...launch, args: [...launch.args, "--no-session-log"], env: { ...launch.env, HOME: home } }),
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
    expect(events.flatMap((event) => (event.kind === "delta" ? [event.text] : [])).join("")).toBe("hi");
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
