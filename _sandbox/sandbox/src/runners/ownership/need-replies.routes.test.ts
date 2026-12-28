import { Hono } from "hono";
import { unstubbed } from "@intentic/testing";
import { type Need, type NeedAnswer, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import type { GateCard } from "@intentic/sandbox-contract/schemas/queued-need";
import type { Services } from "../../composition.js";
import { isolatedAgent } from "../../conversations/registry/agents-store.testing.js";
import { NeedRefusal } from "../../seams/gates/need-refusal.js";
import type { Answerer } from "../../needs/need-kinds.js";
import { createRunnerNeedReplyRoute } from "./need-replies.routes.js";

// A need answer is authoritative only at the parent, scoped to the runner's own placement and never to an identity the
// runner supplies. These use the real applyReply path; the need service double records who it was asked to answer as.

const askedNeed = (card: GateCard): Need =>
    NeedSchema.parse({
        id: "need-remote",
        conversationId: "c1",
        subject: {
            kind: "asked",
            card,
            key: "call-1",
            source: "posture",
            standing: "any",
            gate: "credential",
            words: { doing: "using the credential", notYet: "It has not run yet.", again: "Try it again.", declinedSo: "it did not run" },
        },
        title: "Allow this?",
        status: "open",
        createdAt: 1,
        updatedAt: 1,
    });

const permission = askedNeed({ kind: "permission", requestId: "", toolName: "Bash", displayName: "Run it" });
const release = askedNeed({
    kind: "credential_offer",
    requestId: "",
    offer: { subject: "reddit-work", kind: "capability", lane: "session", scope: "conversation", approvers: ["bob@acme.dev"], why: "The agent asked for it" },
});

const harness = (need: Need, runner = "omen", refusal?: string) => {
    const answers: { readonly answer: NeedAnswer; readonly by: Answerer }[] = [];
    const services = unstubbed<Services>("parent", {
        runners: unstubbed<Services["runners"]>("runners", { verify: async (token) => (token === "runner-token" ? { kind: "enrolled", id: runner, card: runner } : { kind: "unknown" }) }),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => isolatedAgent([], { placement: { kind: "worktree", branch: "agent/c1", runner: "omen", repos: [] } }),
        }),
        needs: unstubbed<Services["needs"]>("needs", {
            get: async () => need,
            answer: async (_id, _answer, by) => {
                if (refusal !== undefined) {
                    throw new NeedRefusal("forbidden", refusal);
                }
                answers.push({ answer: _answer, by });
                return { ...need, status: "met" };
            },
        }),
        cards: unstubbed<Services["cards"]>("cards", {}),
        conversations: unstubbed<Services["conversations"]>("conversations", {}),
    });
    const app = new Hono();
    app.post("/system/runners/replies/need", createRunnerNeedReplyRoute(services));
    const reply = (body: object) =>
        app.request("/system/runners/replies/need", {
            method: "POST",
            headers: { authorization: "Bearer runner-token", "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    return { answers, reply };
};

test("an ordinary need settles at the parent, with no identity from the runner believed", async () => {
    const { answers, reply } = harness(permission);
    const response = await reply({ kind: "permission", requestId: "need-remote", decision: "once", caller: { email: "bob@acme.dev", tier: "owner" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ applied: true });
    expect(answers).toHaveLength(1);
    expect(answers[0]?.by).toEqual({ email: undefined, card: true });
});

test("an identity-restricted refusal leaves the need unanswered", async () => {
    const { answers, reply } = harness(release, "omen", 'Only bob@acme.dev can release "reddit-work".');
    const response = await reply({ kind: "credential_offer", requestId: "need-remote", approve: true, caller: { email: "bob@acme.dev", tier: "owner" } });
    expect(await response.json()).toEqual({ applied: false, refused: 'Only bob@acme.dev can release "reddit-work".' });
    expect(answers).toEqual([]);
});

test("a runner reaches no need of a conversation placed elsewhere", async () => {
    const { answers, reply } = harness(permission, "rog");
    expect(await (await reply({ kind: "permission", requestId: "need-remote", decision: "deny" })).json()).toEqual({ applied: false });
    expect(answers).toEqual([]);
});

test("an ordinary card id is not accepted by the need door", async () => {
    const { answers, reply } = harness(permission);
    const response = await reply({ kind: "question", requestId: "question-1", answers: {} });
    expect(response.status).toBe(400);
    expect(answers).toEqual([]);
});
