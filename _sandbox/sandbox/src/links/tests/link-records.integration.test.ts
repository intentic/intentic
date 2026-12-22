import { createApp } from "../../app.js";
import { clientFor, proven } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { runAgentTurn } from "../../harness/route-turns.testing.js";
import { z } from "zod";

// `POST /diagnostics`, an agent's own question about its sandbox's records. What a contact reads of them, and what `--on`
// a contact answers, is s2s/tests/s2s-calls.integration.test.ts.

const AnswerSchema = z.looseObject({});

test("the diagnostics command's door answers a query in the tools' words, and refuses one it cannot read or a sandbox no contact names", async () => {
    const app = createApp(
        services({
            auth: { authorize: async () => proven("owner@example.com", "owner") },
            turnCheckpoints: { record: async () => {}, of: async () => undefined, all: async () => new Map(), truncate: async () => {} },
            async *agent() {
                yield { kind: "session", sessionId: "sess-records" };
                yield { kind: "done" };
            },
            sessions: { list: async () => [], read: async () => [{ role: "user" as const, text: "why did the land fail" }], readTail: async () => [], search: async () => [], exists: async () => true },
        }),
    );
    const diagnostics = async (body: object) => {
        const answered = await app.request("http://sandbox.test/diagnostics", {
            method: "POST",
            headers: { "x-intentic-agent": "agent-secret", "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        return { status: answered.status, body: AnswerSchema.parse(await answered.json()) };
    };
    await runAgentTurn(clientFor(app), { prompt: "why did the land fail", conversationId: "fair-sage-ey2r", isolated: true });
    expect(await diagnostics({ query: "timeline", conversationId: "fair-sage-ey2r" })).toMatchObject({ status: 200, body: { text: expect.stringContaining("fair-sage-ey2r") } });
    expect((await diagnostics({ query: "restarts" })).status).toBe(200);
    expect((await diagnostics({ query: "everything" })).status).toBe(400);
    expect((await diagnostics({ query: "errors", from: "yesterday" })).status).toBe(400);
    expect(await diagnostics({ query: "restarts", on: "ops" })).toMatchObject({ status: 404, body: { message: expect.stringContaining('No contact is called "ops" here') } });
});
