import "@intentic/testing/dom";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { computed, h, nextTick } from "vue";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import type { CardAnswer } from "../../../../models/conversations/session/cardReplies";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// An answer given as a secret goes to the store, and the card's answer carries its reference: a card's answers are
// recorded, and until 2026-12-28 a password could only be typed into one as words.

const keepSecret = jest.fn(async (_given: { conversationId: string; asked: string; value: string }) => ({ name: `REGISTRY_TOKEN` }));
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ needs: { keepSecret } }) }));

const { default: ChatQuestionCard } = await import("./ChatQuestionCard.vue");
const { answers, releaseQuestion } = await import("../../drafts/questionAnswer");

const REFERENCE = [`{{`, `secret:REGISTRY_TOKEN}}`].join(``);
const TOKEN: AskQuestion = { question: `Which token opens the registry?`, header: ``, multiSelect: false, secret: true, options: [] };
const LICENCE: AskQuestion = { question: `Which licence?`, header: ``, multiSelect: false, options: [{ label: `MIT`, description: `` }] };

const mount = mounting();
const draw = (questions: AskQuestion[]) => {
    const chat = new Conversation(`c1`);
    const sent: CardAnswer[] = [];
    const element = mount(
        {
            render: () =>
                h(ChatQuestionCard, {
                    message: { id: 1, role: `assistant`, text: ``, question: { requestId: `q-secret`, status: `pending`, questions } },
                    settling: false,
                    reply: async (answer: CardAnswer) => void sent.push(answer),
                }),
        },
        {},
        {
            provides: [provided(PANE_VIEW, conversationView(computed(() => chat)))],
            plugins: [(app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })],
        },
    );
    const settled = async (): Promise<void> => {
        for (let turn = 0; turn < 5; turn += 1) {
            await new Promise((done) => setTimeout(done, 0));
        }
    };
    return {
        sent,
        element,
        masked: () => element.querySelector<HTMLInputElement>(`[data-answer-secret] input`),
        press: async (label: string): Promise<void> => {
            const named = (button: Element): string => button.textContent?.trim() || (button.getAttribute(`aria-label`) ?? ``);
            [...element.querySelectorAll(`button`)].find((button) => named(button).startsWith(label))!.click();
            await settled();
        },
        type: async (field: HTMLInputElement | null, typed: string): Promise<void> => {
            field!.value = typed;
            field!.dispatchEvent(new Event(`input`, { bubbles: true }));
            await nextTick();
        },
    };
};

beforeEach(() => {
    keepSecret.mockClear();
    localStorage.clear();
});
afterEach(() => releaseQuestion(`q-secret`, undefined, true));

it(`opens a question that asks for a secret on its masked field, stores the value, and answers with its reference`, async () => {
    const { sent, element, masked, type, press } = draw([TOKEN]);
    // Nothing to pick from, so no lone Other to pick first.
    expect([element.querySelectorAll(`[role="radio"]`).length, masked()?.type]).toEqual([0, `password`]);
    await press(`Submit`);
    expect(sent).toEqual([]);
    await type(masked(), `hunter2`);
    expect(JSON.stringify([...answers.value.values()].map((answer) => answer.snapshot()))).not.toContain(`hunter2`);
    await press(`Submit`);
    expect(keepSecret.mock.calls.map(([given]) => given)).toEqual([{ conversationId: `c1`, asked: TOKEN.question, value: `hunter2` }]);
    expect(sent).toEqual([{ kind: `question`, answers: { [TOKEN.question]: [REFERENCE] } }]);
});

it(`takes a secret under Other by the key beside the field, and holds the answer back while it cannot be stored`, async () => {
    keepSecret.mockRejectedValueOnce(new Error(`the store is read-only`));
    const { sent, element, masked, type, press } = draw([LICENCE]);
    await press(`Other`);
    await press(`Give as secret`);
    await type(masked(), `hunter2`);
    await press(`Submit`);
    expect([sent, masked()?.value]).toEqual([[], `hunter2`]);
    expect(element.textContent).toContain(`Couldn't store the secret`);
    await press(`Submit`);
    expect(sent).toEqual([{ kind: `question`, answers: { [LICENCE.question]: [REFERENCE] } }]);
});

it(`asks before it dismisses a card with a secret typed into it`, async () => {
    const { sent, masked, type, press } = draw([TOKEN]);
    await type(masked(), `hunter2`);
    await press(`Dismiss`);
    expect(sent).toEqual([]);
});
