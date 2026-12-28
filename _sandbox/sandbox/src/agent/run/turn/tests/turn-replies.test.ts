import { unstubbed } from "@intentic/testing";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Caller } from "../../../../auth/auth.js";
import type { Services } from "../../../../composition.js";
import { turnDoors } from "../turn-doors.js";

// The runner's two reply paths: a need goes home without its caller, an ordinary parked card resolves here with the
// caller the parent verified. No runner-local need lookup is allowed to substitute for the parent's answer.

const caller: Caller = { email: "bob@acme.dev", tier: "collaborator", areas: ["src"] };

const harness = (needOutcome: "settled" | "missing" | { readonly refused: string }) => {
    const needs: AgentReply[] = [];
    const local: { readonly reply: AgentReply; readonly caller: Caller | undefined }[] = [];
    const services = unstubbed<Services>("runner", {
        runnerParent: {
            current: unstubbed<NonNullable<Services["runnerParent"]["current"]>>("parent", {
                replyNeed: async (reply) => {
                    needs.push(reply);
                    return needOutcome;
                },
            }),
        },
        needs: unstubbed<Services["needs"]>("needs", {}),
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
    return { local, needs, turns };
};

const needReply = { kind: "permission", requestId: "need-remote", decision: "once" } as const;
const questionReply: AgentReply = { kind: "question", requestId: "question-remote", answers: { Which: ["this"] } };

test("a need-backed reply settles through the parent, not the runner's cards", async () => {
    const { local, needs, turns } = harness("settled");
    expect(await turns.reply(needReply, caller)).toBe("settled");
    expect(needs).toEqual([needReply]);
    expect(local).toEqual([]);
});

test("the parent's need refusal reaches the caller unchanged", async () => {
    const { local, needs, turns } = harness({ refused: "Only the named approver can answer." });
    expect(await turns.reply(needReply, caller)).toEqual({ refused: "Only the named approver can answer." });
    expect(needs).toEqual([needReply]);
    expect(local).toEqual([]);
});

test("an ordinary remote reply preserves the verified parent caller", async () => {
    const { local, needs, turns } = harness("missing");
    expect(await turns.reply(questionReply, caller)).toBe("settled");
    expect(needs).toEqual([]);
    expect(local).toEqual([{ reply: questionReply, caller }]);
});
