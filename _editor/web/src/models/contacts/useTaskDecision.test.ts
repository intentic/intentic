import type { S2sContactTask } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { inSetup, provided } from "../../testing/inSetup";
import { MESSAGES_API, type MessagesApi } from "./messagesApi";
import { forgetOperations } from "../../workbench/operations/operations";
import { useTaskDecision } from "./useTaskDecision";

// Allow and Decline on a contact's task that waits for the owner: each names the task by its contact and the asking
// side's own id, says which answer it is, takes one answer at a time, and says a refusal in the daemon's own words.

afterEach(forgetOperations);

const WAITING: S2sContactTask = {
    contact: `research`,
    contactName: `research-desk`,
    requestId: `rq-churn`,
    conversationId: `link-churn`,
    title: `Churn by cohort`,
    state: `held`,
    askedAt: 1,
    updatedAt: 1,
};

type Call = readonly [contact: string, request: string, approve: boolean];

const decisionWith = (answer: (call: Call) => Promise<S2sContactTask>) => {
    const calls: Call[] = [];
    const api = unstubbed<MessagesApi>(`messages`, {
        decideTask: async (contact, request, approve) => {
            const call = [contact, request, approve] as const;
            calls.push(call);
            return answer(call);
        },
    });
    const { result, stop } = inSetup(() => useTaskDecision(() => WAITING), { provides: [provided(MESSAGES_API, api)] });
    return { decision: result, calls, stop };
};

const answered = async ([, , approve]: Call): Promise<S2sContactTask> => ({ ...WAITING, state: approve ? `running` : `declined` });

it.each([true, false])(`answers a waiting task by its contact and request id, allowed: %p`, async (approve) => {
    const { decision, calls } = decisionWith(answered);
    expect(await decision.decide(approve)).toBe(true);
    expect(calls).toEqual([[`research`, `rq-churn`, approve]]);
    expect([decision.deciding.value, decision.notice.value]).toEqual([false, undefined]);
});

it(`marks the task being answered, and takes no second answer until the daemon has said`, async () => {
    let settle: (task: S2sContactTask) => void = () => undefined;
    const { decision, calls, stop } = decisionWith(() => new Promise((resolve) => (settle = resolve)));
    const first = decision.decide(true);
    expect(decision.deciding.value).toBe(true);
    stop();
    const back = decisionWith(answered);
    expect(back.decision.deciding.value).toBe(true);
    expect(await back.decision.decide(false)).toBe(false);
    expect(back.calls).toEqual([]);
    settle({ ...WAITING, state: `running` });
    expect(await first).toBe(true);
    expect(calls).toEqual([[`research`, `rq-churn`, true]]);
    expect(back.decision.deciding.value).toBe(false);
    back.stop();
});

it(`says a refusal in the daemon's words under what the press was`, async () => {
    const { decision } = decisionWith(async () => {
        throw new Error(`That task is not waiting for an answer any more.`);
    });
    expect(await decision.decide(true)).toBe(false);
    expect(decision.notice.value).toMatchObject({ tone: `danger`, title: `Couldn't allow the task`, detail: `That task is not waiting for an answer any more.` });
    expect(decision.deciding.value).toBe(false);
    expect(await decision.decide(false)).toBe(false);
    expect(decision.notice.value).toMatchObject({ title: `Couldn't decline the task` });
});
