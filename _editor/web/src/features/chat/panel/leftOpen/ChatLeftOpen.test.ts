import "@intentic/testing/dom";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LeftOpen, LeftOpenAnswer, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { type App, computed, nextTick, ref } from "vue";
import * as useSandboxOriginal from "../../../../client/sandbox/useSandbox";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";

// What a closing asked and offered is answered in one place and sent as one message; in a list a press only chooses.

const DROP: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` };
const WHICH: LeftOpenItem = { id: `q2`, kind: `owner`, asks: `open`, text: `Which account should it use?` };
const SIGN: LeftOpenItem = { id: `q3`, kind: `owner`, text: `Sign in to the registry` };
const EXCEL: LeftOpenItem = { id: `w1`, kind: `work`, text: `Stream the Excel export` };
const PROGRESS: LeftOpenItem = { id: `w2`, kind: `work`, text: `Show progress` };

const card = ref<Partial<FleetAgent>>({});
const setAsideLeftOpen = jest.fn(async (_id: string, _held: LeftOpen, _answers: ReadonlyMap<string, LeftOpenAnswer>) => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => card.value, setBreakPolicy: async () => undefined, setAsideLeftOpen }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));
const realUseSandbox = useSandboxOriginal.useSandbox;
jest.doMock("../../../../client/sandbox/useSandbox", () => ({ ...useSandboxOriginal, useSandbox: () => ({ ...realUseSandbox(), reachable: computed(() => true) }) }));

const { default: ChatLeftOpen } = await import("./ChatLeftOpen.vue");
const { forgetLeftAnswers, isAnswered, leftAnswer } = await import("./leftAnswers");

const mount = mounting();
let run = 0;
// Each time the line itself is drawn again: nothing on the page tells one drawn for nothing.
const redrawn = jest.fn();
const counting = (app: App): void => {
    app.mixin({
        updated() {
            if (this.$options.__name === `ChatLeftOpen`) {
                redrawn();
            }
        },
    });
};

// The line over a chat whose last reply left these, whose next turn would run on an account reading as given.
const draw = (items: readonly LeftOpenItem[], on: { spentReopensAt?: number; servingState?: AccountState; connected?: boolean; card?: Partial<FleetAgent> } = {}) => {
    run += 1;
    const [first, ...rest] = items;
    card.value = { attention: { conflict: false } as FleetAgent["attention"], ...on.card, leftOpen: { at: 0, run: `r${run}`, items: [first!, ...rest] } };
    const chat = new Conversation(`c1`);
    const say = jest.spyOn(chat.turn, `say`).mockResolvedValue(undefined);
    const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
    const streaming = ref(false);
    const view = {
        ...conversationView(computed(() => chat)),
        streaming,
        connected: computed(() => on.connected ?? true),
        servingState: computed(() => on.servingState),
        spentReopensAt: ref(on.spentReopensAt),
    };
    const draftMessage = (words: string): void => void (chat.draft.value = words);
    const element = mount(ChatLeftOpen, {}, { provides: [provided(PANE_VIEW, view), provided(CHAT_SURFACE, { imageUrl: () => undefined, draftMessage })], plugins: [counting] });
    const named = (button: HTMLButtonElement): string => (button.textContent?.trim() || button.getAttribute(`aria-label`)) ?? ``;
    const buttons = (within: Element = element) => [...within.querySelectorAll(`button`)];
    const rowOf = (item: LeftOpenItem): Element => [...element.querySelectorAll(`[data-left-open-item]`)].find((row) => row.textContent?.includes(item.text))!;
    const pressIn = async (within: Element, label: string | RegExp): Promise<void> => {
        buttons(within)
            .find((button) => (typeof label === `string` ? named(button) === label : label.test(named(button))))!
            .click();
        await nextTick();
    };
    return {
        chat,
        streaming,
        schedule,
        element,
        sent: () => say.mock.calls.map(([words]) => words),
        aside: () => setAsideLeftOpen.mock.calls.map(([, , answers]) => [...answers.keys()]),
        answered: () => setAsideLeftOpen.mock.calls.map(([, , answers]) => Object.fromEntries(answers)),
        words: (): string => element.textContent?.replaceAll(/\s+/gu, ` `).trim() ?? ``,
        button: (label: string) => buttons().find((button) => named(button) === label),
        press: (label: string | RegExp) => pressIn(element, label),
        pick: (item: LeftOpenItem, label: string) => pressIn(rowOf(item), label),
        fields: () => [...element.querySelectorAll(`textarea`)],
    };
};

beforeEach(() => {
    setAsideLeftOpen.mockClear();
    forgetLeftAnswers(`c1`, [DROP, WHICH, SIGN, EXCEL, PROGRESS]);
});

describe(`offers alone`, () => {
    it(`fold to the first of them and how many more, and are all taken on one press`, async () => {
        const { words, sent, aside, press } = draw([EXCEL, PROGRESS]);
        expect(words()).toMatch(/Could also do\s*Stream the Excel export\s*\+1/u);
        expect(words()).not.toContain(PROGRESS.text);
        await press(`Do all`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}`]);
        // What was asked for stays on the record: the next closing says whether it was done.
        expect(aside()).toEqual([]);
    });

    // 2026-12-25: "Do this" on one of a list sent that one there and then, so it was one of them or all.
    it(`are picked one by one, nothing sent until the list's own press`, async () => {
        const { sent, aside, answered, press, pick, button } = draw([EXCEL, PROGRESS]);
        await press(`Unfold`);
        await pick(EXCEL, `Do it`);
        await pick(PROGRESS, `Skip`);
        expect(sent()).toEqual([]);
        expect(button(`Do all`)).toBeUndefined();
        await press(`Send 2 answers`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n\nNot needed:\n- ${PROGRESS.text}`]);
        expect(aside()).toEqual([[`w2`]]);
        // With how it was answered, so the next closing that mentions it does not offer it again.
        expect(answered()).toEqual([{ w2: { pick: `skip`, words: `` } }]);
    });

    it(`start no turn when every one picked is turned down`, async () => {
        const { sent, aside, press, pick } = draw([EXCEL, PROGRESS]);
        await press(`Unfold`);
        await pick(EXCEL, `Skip`);
        await press(`Skip 1`);
        expect([sent(), aside()]).toEqual([[], [[`w1`]]]);
    });

    it(`take the reader's own words with them`, async () => {
        const { sent, press, pick, fields } = draw([EXCEL, PROGRESS]);
        await press(`Unfold`);
        expect(fields()).toEqual([]);
        await pick(EXCEL, `In your own words`);
        const [field] = fields();
        field!.value = `only the big ones`;
        field!.dispatchEvent(new Event(`input`));
        await nextTick();
        await press(`Send answer`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text} → only the big ones`]);
    });

    it.each([[`now`, true], [undefined, false]] as const)(`open a fresh session where one pays (%s)`, async (freshPays, fresh) => {
        const attention = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false } as FleetAgent["attention"];
        const { chat, press } = draw([EXCEL], { card: { status: `ready`, attention, updatedAt: 0, ...(freshPays === undefined ? {} : { freshPays }) } });
        chat.draft.value = `half a thought`;
        await press(`Do it`);
        expect([chat.startFresh.value, chat.draft.value]).toEqual([fresh, `half a thought`]);
    });
});

describe(`with something asked`, () => {
    it(`sends one question's answer on the press, and takes it off the record`, async () => {
        const { sent, aside, press } = draw([DROP]);
        await press(`Yes`);
        expect([sent(), aside()]).toEqual([[`Drop the old column?\n→ Yes.`], [[`q1`]]]);
    });

    // As two lines, an offer taken up in one took the questions in the other off the record unanswered.
    it(`sends answers and offers as one message, naming the question it leaves open`, async () => {
        const { sent, aside, pick, press, button } = draw([DROP, SIGN, EXCEL, PROGRESS]);
        expect(button(`Send answer`)?.disabled).toBe(true);
        await pick(DROP, `No`);
        await press(/^Could also do/u);
        await pick(EXCEL, `Do it`);
        await press(`Send 2 answers`);
        expect(sent()).toEqual([`${DROP.text}\n→ No.\n\n${SIGN.text}\n→ No answer yet.\n\nDo this too:\n- ${EXCEL.text}`]);
        expect(aside()).toEqual([[`q1`]]);
        expect([DROP, EXCEL].some((item) => isAnswered(leftAnswer(`c1`, item)))).toBe(false);
    });

    it(`sends on Enter once every question has its answer, whatever is offered beside them`, async () => {
        const { sent, pick, fields } = draw([DROP, WHICH, EXCEL]);
        const [field] = fields();
        field!.value = `the work one`;
        field!.dispatchEvent(new Event(`input`));
        const enter = () => field!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true }));
        enter();
        expect(sent()).toEqual([]);
        await pick(DROP, `Yes`);
        enter();
        expect(sent()).toEqual([`${DROP.text}\n→ Yes.\n\n${WHICH.text}\n→ the work one`]);
    });

    // 2026-12-25: one question with seven offers drawn out under it read as eight things that needed the reader.
    it(`folds what is offered beside it to one line`, async () => {
        const { words, press } = draw([DROP, EXCEL, PROGRESS]);
        expect(words()).toMatch(/Could also do\s*Stream the Excel export\s*\+1/u);
        expect(words()).not.toContain(PROGRESS.text);
        await press(/^Could also do/u);
        expect(words()).toContain(PROGRESS.text);
    });

    it(`takes a pick back when it is pressed again`, async () => {
        const { button, pick } = draw([DROP, WHICH]);
        await pick(DROP, `Yes`);
        expect(button(`Yes`)?.getAttribute(`aria-pressed`)).toBe(`true`);
        await pick(DROP, `Yes`);
        expect([button(`Yes`)?.getAttribute(`aria-pressed`), button(`Send answer`)?.disabled]).toEqual([`false`, true]);
    });
});

// It was drawn again for every key typed into the message box.
it(`is drawn again when the message takes one of its items, and for no other key`, async () => {
    const { chat, words } = draw([DROP, EXCEL]);
    redrawn.mockClear();
    for (const typed of [`S`, `St`, `Str`]) {
        chat.draft.value = typed;
        await nextTick();
    }
    expect(redrawn).not.toHaveBeenCalled();
    chat.draft.value = EXCEL.text;
    await nextTick();
    expect(redrawn).toHaveBeenCalledTimes(1);
    expect(words()).not.toContain(EXCEL.text);
});

it(`draws nothing while a turn streams, whose own closing says it anew`, async () => {
    const { streaming, words } = draw([DROP, EXCEL]);
    streaming.value = true;
    await nextTick();
    expect(words()).toBe(``);
});

describe(`on an account that would refuse it`, () => {
    it(`books for the reopen, says when on the press, and offers nothing twice while that waits`, async () => {
        const spentReopensAt = Math.round(Date.now() / 1_000) + 74 * 60;
        const { chat, sent, schedule, words, press } = draw([EXCEL, PROGRESS], { spentReopensAt });
        await press(/Do in 7\dm$/u);
        const both = `Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}`;
        expect(schedule.mock.calls).toEqual([[both, { sendAt: spentReopensAt * 1_000, sendAtReopen: true }]]);
        expect(sent()).toEqual([]);
        chat.queue.value = { revision: 1, items: [{ id: `m1`, text: `Do this too:\n- ${EXCEL.text}`, voice: `person`, queuedAt: 0, revision: 1 }] };
        await nextTick();
        expect(words()).toContain(PROGRESS.text);
        expect(words()).not.toContain(EXCEL.text);
        chat.queue.value = { revision: 2, items: [{ id: `m1`, text: both, voice: `person`, queuedAt: 0, revision: 2 }] };
        await nextTick();
        expect(words()).toBe(``);
    });

    it.each<[string, Parameters<typeof draw>[1]]>([
        [`an account that reads spent with no reset named`, { servingState: { kind: `spent` } as AccountState }],
        [`a chat with nothing connected to send with`, { connected: false }],
    ])(`writes the words into the message box for %s`, async (_why, on) => {
        const { chat, sent, schedule, words, press } = draw([EXCEL, PROGRESS], on);
        await press(`Add to message`);
        expect(chat.draft.value).toBe(`Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}`);
        expect([sent().length, schedule.mock.calls.length, words()]).toEqual([0, 0, ``]);
    });

    it(`keeps a question whose answer is only written into the message box until it is sent`, async () => {
        const { chat, aside, words, press } = draw([DROP], { servingState: { kind: `spent` } as AccountState });
        await press(`Yes`);
        expect([chat.draft.value, aside(), words()]).toEqual([`Drop the old column?\n→ Yes.`, [], ``]);
        chat.draft.value = ``;
        await nextTick();
        expect(words()).toContain(DROP.text);
    });
});
