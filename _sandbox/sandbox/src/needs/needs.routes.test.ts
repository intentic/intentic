import type { Need, NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { memberRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { call } from "@orpc/server";
import { unstubbed } from "@intentic/testing";
import { contextAs, type OrpcContext } from "../app-env.js";
import type { Needs } from "./needs.js";
import { createNeedsRoutes, type NeedsRoutesDeps } from "./needs.routes.js";
import { opt } from "../opt.js";
import { provenTurnHeaders } from "../seams/workload-stamp.testing.js";
import { personActor, toolActor } from "../auth/actor.js";

// A release is the one need its gate answers rather than the tier: the owner names its approvers from the whole roster,
// so a viewer named on it must be able to release it, through a door of its own that takes nothing but a release.

const need = (subject: Need["subject"]): Need => ({
    id: "need-1",
    conversationId: "conv-1",
    subject,
    title: "Release reddit-work",
    status: "open",
    createdAt: 1,
    updatedAt: 1,
});

const as = (email: string, role: MemberTier): OrpcContext =>
    contextAs(personActor({ email, tier: role, methods: ["google"] }), { headers: new Headers(), method: "POST", url: "/needs/need-1/release" });

const routesOver = (held: Need, maintainer = false, keepsSecrets = false) => {
    const kept: { readonly asked: string; readonly value: string }[] = [];
    const answers: { readonly answer: NeedAnswer; readonly email: string | undefined; readonly maintainer?: true; readonly keepsSecrets?: true }[] = [];
    const deps: NeedsRoutesDeps = {
        needs: unstubbed<Needs>("needs", {
            get: async () => held,
            answer: async (_id, answer, by) => {
                answers.push({ answer, email: by.email, ...opt("maintainer", by.maintainer), ...opt("keepsSecrets", by.keepsSecrets) });
                return { ...held, status: answer.kind === "decline" ? "declined" : "met" };
            },
        }),
        keepSecret: async ({ asked, value }) => {
            kept.push({ asked, value });
            return "SUDO_PASSWORD";
        },
        grants: unstubbed<NeedsRoutesDeps["grants"]>("grants", {}),
        visible: (caller) => caller.email !== "outsider@example.com",
        maintains: async () => maintainer,
        keepsSecrets: async () => keepsSecrets,
    };
    return { routes: createNeedsRoutes(deps), answers, kept };
};

const RELEASE = need({ kind: "release", subject: "reddit-work", approvers: ["rin@example.com"] });

// (2026-12-28) A value given as an answer, from any field that takes one.
describe("needs.keepSecret", () => {
    test("is the operating tier's, as every answer that puts a credential in motion is", () => {
        expect(memberRefusal({ tier: "viewer" }, "POST", "/needs/secrets")).toEqual({ error: "maintainer access required", floor: "maintainer", reason: "floor" });
        expect(memberRefusal({ tier: "maintainer" }, "POST", "/needs/secrets")).toBeUndefined();
    });

    test("answers the name alone, and keeps nothing for somebody who may not see the conversation", async () => {
        const { routes, kept } = routesOver(RELEASE);
        const given = { conversationId: "conv-1", asked: "Sudo password", value: "hunter2" };
        expect(await call(routes.keepSecret, given, { context: as("rin@example.com", "maintainer") })).toEqual({ name: "SUDO_PASSWORD" });
        await expect(call(routes.keepSecret, given, { context: as("outsider@example.com", "maintainer") })).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(kept).toEqual([{ asked: "Sudo password", value: "hunter2" }]);
    });
});

describe("needs.release", () => {
    test("is floored where every member reaches it, while the other answers stay the operating tier's", () => {
        expect(memberRefusal({ tier: "viewer" }, "POST", "/needs/need-1/release")).toBeUndefined();
        expect(memberRefusal({ tier: "viewer" }, "POST", "/needs/need-1/answer")).toEqual({ error: "maintainer access required", floor: "maintainer", reason: "floor" });
        expect(memberRefusal({ tier: "guest" }, "POST", "/needs/need-1/release")).toEqual({ error: "not open to a guest member", floor: "viewer", reason: "guest" });
    });

    test("carries a named viewer's release and decline to the need, which decides who may answer", async () => {
        const { routes, answers } = routesOver(RELEASE);
        expect(await call(routes.release, { id: "need-1", answer: "release" }, { context: as("rin@example.com", "viewer") })).toMatchObject({ status: "met" });
        expect(await call(routes.release, { id: "need-1", answer: "decline" }, { context: as("rin@example.com", "viewer") })).toMatchObject({ status: "declined" });
        expect(answers).toEqual([
            { answer: { kind: "release" }, email: "rin@example.com" },
            { answer: { kind: "decline" }, email: "rin@example.com" },
        ]);
    });

    test("answers nothing but a release, so the door widens no other need", async () => {
        const { routes, answers } = routesOver(need({ kind: "environment", tool: "ffmpeg", steps: "RUN apt-get install -y ffmpeg" }));
        await expect(call(routes.release, { id: "need-1", answer: "release" }, { context: as("rin@example.com", "viewer") })).rejects.toMatchObject({
            code: "BAD_REQUEST",
        });
        expect(answers).toEqual([]);
    });
});

// (2026-11-22) A host-power card's yes changes one of the owner's computers, so its kind asks whether the request's own
// bearer clears the maintainer floor, as the Devices view's door does; the answer route says so on the answerer.
describe("needs.answer", () => {
    const POWER = need({ kind: "host-power", device: "rog", findings: [], dueAt: 1 });

    test("says the answerer is a maintainer only when the request's own bearer clears that floor", async () => {
        const signedIn = routesOver(POWER, true);
        await call(signedIn.routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: as("owner@example.com", "owner") });
        expect(signedIn.answers).toEqual([{ answer: { kind: "approve" }, email: "owner@example.com", maintainer: true }]);
        // A machine credential the route admits: no person, and no bearer that clears the floor.
        const panel = routesOver(POWER, false);
        await call(panel.routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: { headers: new Headers(), method: "POST", url: "/needs/need-1/answer", actor: toolActor("panel") } });
        expect(panel.answers).toEqual([{ answer: { kind: "approve" }, email: undefined }]);
    });

    // The Deployments board grants a stack its secrets on the Secrets right; its card is held to the same one.
    test("lets a person who manages the secrets answer for a stack's below Full access, and nothing else", async () => {
        const manages = { tier: "writer", manages: ["secrets"] } as const;
        expect(memberRefusal(manages, "POST", "/needs/need-1/answer")).toBeUndefined();
        expect(memberRefusal({ tier: "writer" }, "POST", "/needs/need-1/answer")).toMatchObject({ floor: "maintainer" });

        const stack = routesOver(need({ kind: "deploy", repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL"], ungranted: ["DB_URL"] }), false, true);
        await call(stack.routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: as("ops@example.com", "writer") });
        expect(stack.answers).toEqual([{ answer: { kind: "approve" }, email: "ops@example.com", keepsSecrets: true }]);

        const power = routesOver(POWER, false, true);
        await expect(call(power.routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: as("ops@example.com", "writer") })).rejects.toMatchObject({
            code: "FORBIDDEN",
        });
        expect(power.answers).toEqual([]);
    });
});

// An editor from before a gate's ask was a need draws that ask as its card alone, and would otherwise draw it twice.
test("needs.list leaves out what a gate asks on a card, unless the reader asks for those too", async () => {
    const words = { doing: "running this", notYet: "It has not run yet", again: "Run it again.", declinedSo: "it did not run" };
    const card = { kind: "permission", requestId: "", toolName: "Bash", title: "Run it?" } as const;
    const onCard = { ...need({ kind: "asked", gate: "command", key: "k", source: "posture", standing: "any", words, card }), id: "need-2" };
    const routes = createNeedsRoutes({
        needs: unstubbed<Needs>("needs", { list: async () => [RELEASE, onCard] }),
        grants: unstubbed<NeedsRoutesDeps["grants"]>("grants", {}),
        keepSecret: async () => "UNASKED",
        visible: () => true,
        maintains: async () => false,
        keepsSecrets: async () => false,
    });
    expect(await call(routes.list, {}, { context: as("owner@example.com", "owner") })).toEqual({ needs: [RELEASE] });
    expect(await call(routes.list, { asks: "true" }, { context: as("owner@example.com", "owner") })).toEqual({ needs: [RELEASE, onCard] });
});

// Every turn presents the same agent token: the conversation an agent's shell names is believed only with its turn's
// proof, and one naming none raises a need in the one live turn but takes back or reads none of its.
describe("an agent's shell", () => {
    const shell = (headers: Record<string, string>): OrpcContext => ({ headers: new Headers({ "x-intentic-agent": "agent-token", ...headers }), method: "POST", url: "/needs/need-1/withdraw", actor: toolActor("agent") });
    const withdrawn: (string | undefined)[] = [];
    const routes = createNeedsRoutes({
        needs: unstubbed<Needs>("needs", {
            withdraw: async (_id, conversationId) => {
                withdrawn.push(conversationId);
                return { ...RELEASE, status: "cancelled" };
            },
            mine: async () => [RELEASE],
        }),
        grants: unstubbed<NeedsRoutesDeps["grants"]>("grants", {}),
        keepSecret: async () => "UNASKED",
        visible: () => true,
        maintains: async () => false,
        keepsSecrets: async () => false,
    });

    test("withdraws as the conversation it proves, and is refused for a bare name or none", async () => {
        await call(routes.withdraw, { id: "need-1" }, { context: shell(provenTurnHeaders("conv-1")) });
        await expect(call(routes.withdraw, { id: "need-1" }, { context: shell({ "x-intentic-conversation": "conv-1" }) })).rejects.toMatchObject({
            code: "FORBIDDEN",
            message: expect.stringContaining('names conversation "conv-1" without the proof its turn carries'),
        });
        await expect(call(routes.withdraw, { id: "need-1" }, { context: shell({}) })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(withdrawn).toEqual(["conv-1"]);
    });

    test("lists its own needs only when it proves which turn it is", async () => {
        expect(await call(routes.mine, undefined, { context: shell(provenTurnHeaders("conv-1")) })).toEqual({ needs: [RELEASE] });
        expect(await call(routes.mine, undefined, { context: shell({}) })).toEqual({ needs: [] });
    });
});

// A change to a phone's rules is asked from the assistant of the person they hold, which is often private to them; the
// card is whoever manages the phone's all the same, and shows them nothing else of that conversation.
describe("a phone's rules asked for in a conversation its manager may not see", () => {
    const routesHiding = (held: Need) => {
        const answered: NeedAnswer[] = [];
        const routes = createNeedsRoutes({
            needs: unstubbed<Needs>("needs", {
                get: async () => held,
                list: async () => [held],
                answer: async (_id, answer) => {
                    answered.push(answer);
                    return { ...held, status: "met" };
                },
            }),
            grants: unstubbed<NeedsRoutesDeps["grants"]>("grants", {}),
            keepSecret: async () => "UNASKED",
            visible: () => false,
            maintains: async () => true,
            keepsSecrets: async () => true,
        });
        return { routes, answered };
    };
    const RULES = need({ kind: "phone-rules", phone: "pixel", rules: [], before: [] });

    test("is listed to a maintainer and answered by them, and is nobody else's to read", async () => {
        const { routes, answered } = routesHiding(RULES);
        const { needs } = await call(routes.list, {}, { context: as("pat@example.com", "maintainer") });
        expect(needs.map((one) => one.id)).toEqual(["need-1"]);
        await call(routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: as("pat@example.com", "maintainer") });
        expect(answered).toEqual([{ kind: "approve" }]);
        expect(await call(routes.list, {}, { context: as("lee@example.com", "writer") })).toEqual({ needs: [] });
    });

    test("any other need of that conversation stays hidden from them", async () => {
        const { routes, answered } = routesHiding(need({ kind: "environment", tool: "ffmpeg", steps: "RUN true" }));
        expect(await call(routes.list, {}, { context: as("pat@example.com", "maintainer") })).toEqual({ needs: [] });
        await expect(call(routes.answer, { id: "need-1", answer: { kind: "approve" } }, { context: as("pat@example.com", "maintainer") })).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(answered).toEqual([]);
    });
});
