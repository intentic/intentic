import { unstubbed } from "@intentic/testing";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type Need, type NeedAnswer, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import type { Caller } from "../../../../auth/auth.js";
import type { Services } from "../../../../composition.js";
import type { Answerer } from "../../../../needs/need-kinds.js";
import { turnDoors } from "../turn-doors.js";

// What a runner does with an answer its parent forwards: a gate's ask is a need of the runner's own, any other card is
// parked in its registry, and both are answered as the person the parent verified.

const member: Caller = { email: "bob@acme.dev", tier: "collaborator", areas: ["src"] };
const owner: Caller = { email: "ann@acme.dev", tier: "owner" };

const askedNeed = (card: object, gate: string): Need =>
    NeedSchema.parse({
        id: "need-1",
        conversationId: "c1",
        subject: {
            kind: "asked",
            card,
            key: "call-1",
            source: "posture",
            standing: "any",
            gate,
            words: { doing: "running it", notYet: "It has not run yet.", again: "Try it again.", declinedSo: "it did not run" },
        },
        title: "Allow this?",
        status: "open",
        createdAt: 1,
        updatedAt: 1,
    });

const command = askedNeed({ kind: "permission", requestId: "", toolName: "Bash", displayName: "Run it" }, "credential");
const ownersOwn = askedNeed({ kind: "permission", requestId: "", toolName: "secrets.hosts", displayName: "Loosen it" }, "credential");

const harness = (options: { readonly need?: Need; readonly runner?: boolean } = {}) => {
    const answered: { readonly answer: NeedAnswer; readonly by: Answerer }[] = [];
    const local: { readonly reply: AgentReply; readonly caller: Caller | undefined }[] = [];
    const services = unstubbed<Services>("runner", {
        auth: undefined,
        runnerParent: options.runner === false ? {} : { current: unstubbed<NonNullable<Services["runnerParent"]["current"]>>("parent", {}) },
        needs: unstubbed<Services["needs"]>("needs", {
            get: async (id) => (id === options.need?.id ? options.need : undefined),
            answer: async (_id, answer, by) => {
                answered.push({ answer, by });
                return { ...command, status: "met" };
            },
        }),
        conversations: unstubbed<Services["conversations"]>("conversations", {
            holdings: () => unstubbed("holdings", { get: () => undefined }),
        }),
        cards: unstubbed<Services["cards"]>("cards", {
            conversationOf: () => "conversation-remote",
            resolve: (reply, by) => {
                local.push({ reply, caller: by });
                return "settled";
            },
        }),
    });
    const turns = turnDoors(
        () => services,
        async function* () {
            yield { kind: "done" };
        },
    );
    return { local, answered, turns };
};

const allow = { kind: "permission", requestId: "need-1", decision: "once" } as const;
const questionReply: AgentReply = { kind: "question", requestId: "question-remote", answers: { Which: ["this"] } };

test("a gate's ask raised on this runner is answered here, as the person the parent verified", async () => {
    const { local, answered, turns } = harness({ need: command });
    expect(await turns.reply(allow, member)).toBe("settled");
    expect(answered.map(({ by }) => by)).toEqual([{ email: "bob@acme.dev", card: true }]);
    expect(local).toEqual([]);
});

test("a card that is the owner's alone is held to the tier the parent vouched for, since a runner knows no owner", async () => {
    const refused = harness({ need: ownersOwn });
    expect(await refused.turns.reply(allow, member)).toEqual({ refused: "Only the owner can loosen a secret's host guard." });
    expect(refused.answered).toEqual([]);
    const taken = harness({ need: ownersOwn });
    expect(await taken.turns.reply(allow, owner)).toBe("settled");
    expect(taken.answered.map(({ by }) => by)).toEqual([{ email: "ann@acme.dev", card: true, maintainer: true }]);
});

test("a gate's ask takes no answer with nobody behind it, nor one this runner did not raise, nor off a runner", async () => {
    for (const [options, caller] of [
        [{ need: command }, undefined],
        [{}, owner],
        [{ need: command, runner: false }, owner],
    ] as const) {
        const { answered, local, turns } = harness(options);
        expect(await turns.reply(allow, caller)).toBe("missing");
        expect(answered).toEqual([]);
        expect(local).toEqual([]);
    }
});

test("an ordinary remote reply preserves the verified parent caller", async () => {
    const { local, answered, turns } = harness();
    expect(await turns.reply(questionReply, member)).toBe("settled");
    expect(answered).toEqual([]);
    expect(local).toEqual([{ reply: questionReply, caller: member }]);
});
