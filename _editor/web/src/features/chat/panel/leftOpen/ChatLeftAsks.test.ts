import "@intentic/testing/dom";
import type { LeftOpen, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { nextTick, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const DROP: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` };
const WHICH: LeftOpenItem = { id: `q2`, kind: `owner`, asks: `open`, text: `Which account should it use?` };
const DOCS: LeftOpenItem = { id: `w1`, kind: `work`, text: `Describe it in the guide` };

const card = ref<{ leftOpen?: LeftOpen }>({});
const streaming = ref(false);
// As a real send does: the turn it starts streams here from that moment on.
const send = jest.fn(async (_words: string) => {
    streaming.value = true;
});
const setAsideLeftOpen = jest.fn(async (_id: string, _held: LeftOpen, _items: readonly string[] | undefined) => {});
jest.doMock("../../../../models/fleet/useAgents", () => ({ useAgents: () => ({ agentById: () => card.value, setAsideLeftOpen }) }));
jest.doMock("../../../../models/conversations/panel/useChat-view", () => ({ usePaneView: () => ({ conversation: ref({ conversationId: `c1` }), streaming, send }) }));
jest.doMock("../../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ reachable: ref(true) }) }));

const { default: ChatLeftAsks } = await import("./ChatLeftAsks.vue");
const { forgetLeftAnswers, isAnswered, leftAnswer } = await import("./leftAnswers");

const mount = mounting();
const line = () => {
    const element = mount(ChatLeftAsks);
    const button = (text: string) => [...element.querySelectorAll(`button`)].find((each) => each.textContent?.trim() === text);
    return {
        element,
        button,
        fields: () => [...element.querySelectorAll(`textarea`)],
        press: async (text: string): Promise<void> => {
            button(text)!.click();
            await nextTick();
        },
    };
};
const asked = (...items: [LeftOpenItem, ...LeftOpenItem[]]): void => {
    card.value = { leftOpen: { at: 0, run: `r1`, items } };
};

beforeEach(() => {
    streaming.value = false;
    send.mockClear();
    setAsideLeftOpen.mockClear();
    forgetLeftAnswers(`c1`, [DROP, WHICH]);
});

it(`draws nothing for work nobody has to answer, nor while a turn streams`, () => {
    asked(DOCS);
    expect(line().element.textContent).toBe(``);
    asked(DROP);
    streaming.value = true;
    expect(line().element.textContent).toBe(``);
});

it(`sends one question's answer on the press, and takes the question off the record`, async () => {
    asked(DROP, DOCS);
    const { press } = line();
    await press(`Yes`);
    expect(send.mock.calls).toEqual([[`Drop the old column?\n→ Yes.`]]);
    expect(setAsideLeftOpen.mock.calls.map(([id, , items]) => [id, items])).toEqual([[`c1`, [`q1`]]]);
});

it(`takes several answers and sends them as one message, keeping none of them`, async () => {
    asked(DROP, WHICH);
    const { button, fields, press } = line();
    expect(button(`Send answer`)?.disabled).toBe(true);
    await press(`No`);
    const [, words] = fields();
    words!.value = `the work one`;
    words!.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(button(`Send 2 answers`)?.disabled).toBe(false);
    words!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true }));
    expect(send.mock.calls).toEqual([[`Drop the old column?\n→ No.\n\nWhich account should it use?\n→ the work one`]]);
    expect(setAsideLeftOpen.mock.calls.map(([, , items]) => items)).toEqual([[`q1`, `q2`]]);
    expect([DROP, WHICH].some((item) => isAnswered(leftAnswer(`c1`, item)))).toBe(false);
});

it(`takes a pick back when it is pressed again`, async () => {
    asked(DROP, WHICH);
    const { button, press } = line();
    await press(`Yes`);
    expect(button(`Yes`)?.getAttribute(`aria-pressed`)).toBe(`true`);
    await press(`Yes`);
    expect([button(`Yes`)?.getAttribute(`aria-pressed`), button(`Send answer`)?.disabled]).toEqual([`false`, true]);
});
