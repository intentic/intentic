import "@intentic/testing/dom";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LeftOpen, LeftOpenAnswer, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { type App, computed, defineComponent, h, nextTick, ref } from "vue";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";

// What a closing asked and offered is answered one question at a time on one line, or in any order in its list, and sent
// as one message.

const DROP: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` };
const WHICH: LeftOpenItem = { id: `q2`, kind: `owner`, asks: `open`, text: `Which account should it use?` };
const SIGN: LeftOpenItem = { id: `q3`, kind: `owner`, text: `Sign in to the registry` };
const EXCEL: LeftOpenItem = { id: `w1`, kind: `work`, text: `Stream the Excel export` };
const PROGRESS: LeftOpenItem = { id: `w2`, kind: `work`, text: `Show progress` };
const APPROVAL: LeftOpenItem = { id: `q4`, kind: `owner`, asks: `open`, text: `answer fawn-8r92's approval card for deleting its leftover test files on jurek` };

const card = ref<Partial<FleetAgent>>({});
const setAsideLeftOpen = jest.fn(async (_id: string, _held: LeftOpen, _answers: ReadonlyMap<string, LeftOpenAnswer>) => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => card.value, setBreakPolicy: async () => undefined, setAsideLeftOpen }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));

const { default: ChatLeftOpen } = await import("./ChatLeftOpen.vue");
const { default: ChatDock } = await import("../dock/ChatDock.vue");
const { provideDock } = await import("../dock/dockSeats");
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
    let dock!: ReturnType<typeof provideDock>;
    const Host = defineComponent(() => {
        dock = provideDock(() => `c1:${run}`);
        return () => h(ChatDock, () => h(ChatLeftOpen));
    });
    const element = mount(Host, {}, { provides: [provided(PANE_VIEW, view), provided(CHAT_SURFACE, { imageUrl: () => undefined, draftMessage })], plugins: [counting] });
    const named = (button: HTMLButtonElement): string => (button.textContent?.trim() || button.getAttribute(`aria-label`)) ?? ``;
    const buttons = (within: Element = element) => [...within.querySelectorAll(`button`)];
    const list = (): Element => element.querySelector(`[data-left-open-list]`)!;
    const rowOf = (item: LeftOpenItem): Element => [...list().querySelectorAll(`[data-left-open-item]`)].find((row) => row.textContent?.includes(item.text))!;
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
        /** What the line says, whatever is open over it. */
        words: (): string => element.querySelector(`[data-left-open]`)?.textContent?.replaceAll(/\s+/gu, ` `).trim() ?? ``,
        button: (label: string) => buttons().find((button) => named(button) === label),
        press: (label: string | RegExp) => pressIn(element, label),
        /** Opens everything it stands for, as pressing its count does. */
        open: async (): Promise<void> => {
            const count = element.querySelector<HTMLElement>(`[data-dock-list]`)!;
            count.click();
            await nextTick();
        },
        listed: (): string => list().textContent?.replaceAll(/\s+/gu, ` `).trim() ?? ``,
        pressListed: (label: string | RegExp) => pressIn(list(), label),
        listedButton: (label: string) => buttons(list()).find((button) => named(button) === label),
        pick: (item: LeftOpenItem, label: string) => pressIn(rowOf(item), label),
        fields: () => [...list().querySelectorAll(`textarea`)],
        /** What the message box says while the line takes its words, and those words sent to it. */
        placeholder: () => (dock.shown.value?.words ?? dock.shown.value?.along)?.placeholder,
        say: async (typed: string): Promise<void> => {
            dock.shown.value!.words!.take(typed);
            await nextTick();
        },
        /** A message sent past the line, as it goes out. */
        carried: (message: string): string => dock.shown.value?.along?.carry(message) ?? message,
        /** Half a sentence in the message box, taken for this line's (dockAnswer.ts). */
        typing: (typed: string): void => {
            chat.draft.value = typed;
            dock.typing.value = dock.shown.value!.seat;
        },
    };
};

beforeEach(() => {
    setAsideLeftOpen.mockClear();
    forgetLeftAnswers(`c1`, [DROP, WHICH, SIGN, EXCEL, PROGRESS, APPROVAL]);
});

describe(`offers alone`, () => {
    it(`fold to the first of them and how many more, and are all taken on one press`, async () => {
        const { words, sent, aside, press, placeholder } = draw([EXCEL, PROGRESS]);
        expect(words()).toMatch(/Could also do\s*Stream the Excel export\s*\+1/u);
        expect(words()).not.toContain(PROGRESS.text);
        // Nobody has to answer an offer, so what is typed under one is the next message.
        expect(placeholder()).toBeUndefined();
        await press(`Do all`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}`]);
        // What was asked for stays on the record: the next closing says whether it was done.
        expect(aside()).toEqual([]);
    });

    // 2026-12-25: "Do this" on one of a list sent that one there and then, so it was one of them or all.
    it(`are picked one by one, nothing sent until the list's own press`, async () => {
        const { sent, aside, answered, open, pressListed, pick, listedButton } = draw([EXCEL, PROGRESS]);
        await open();
        await pick(EXCEL, `Do it`);
        await pick(PROGRESS, `Skip`);
        expect(sent()).toEqual([]);
        expect(listedButton(`Do all`)).toBeUndefined();
        await pressListed(`Send 2 answers`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n\nNot needed:\n- ${PROGRESS.text}`]);
        expect(aside()).toEqual([[`w2`]]);
        // With how it was answered, so the next closing that mentions it does not offer it again.
        expect(answered()).toEqual([{ w2: { pick: `skip`, words: `` } }]);
    });

    it(`start no turn when every one picked is turned down`, async () => {
        const { sent, aside, open, pressListed, pick } = draw([EXCEL, PROGRESS]);
        await open();
        await pick(EXCEL, `Skip`);
        await pressListed(`Skip 1`);
        expect([sent(), aside()]).toEqual([[], [[`w1`]]]);
    });

    it(`take the reader's own words with them`, async () => {
        const { sent, open, pressListed, pick, fields } = draw([EXCEL, PROGRESS]);
        await open();
        expect(fields()).toEqual([]);
        await pick(EXCEL, `In your own words`);
        const [field] = fields();
        field!.value = `only the big ones`;
        field!.dispatchEvent(new Event(`input`));
        await nextTick();
        await pressListed(`Send answer`);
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

    // Five questions drawn as a list took more than half of a side pane (2026-12-27).
    it(`goes through its questions one at a time, and sends them together once the last has its answer`, async () => {
        const { sent, aside, words, press, say, placeholder, button } = draw([DROP, WHICH]);
        expect(words()).toMatch(/^Drop the old column\?\s*1\/2/u);
        expect(words()).not.toContain(WHICH.text);
        await press(`Yes`);
        expect(words()).toMatch(/^Which account should it use\?\s*2\/2/u);
        expect([sent(), button(`Send 2 answers`)]).toEqual([[], undefined]);
        // No field on the line: the message box under it is the field.
        expect(placeholder()).toBe(`Or answer in your own words…`);
        await say(`the work one`);
        expect(words()).toMatch(/^All answered\s*Yes · the work one/u);
        expect(placeholder()).toBe(`Add a note to your answers…`);
        await press(`Send 2 answers`);
        expect([sent(), aside()]).toEqual([[`${DROP.text}\n→ Yes.\n\n${WHICH.text}\n→ the work one`], [[`q1`, `q2`]]]);
        expect([DROP, WHICH].some((item) => isAnswered(leftAnswer(`c1`, item)))).toBe(false);
    });

    // 2026-12-28: with several asked, the way past one was to answer it.
    it(`skips one of several on the line, brings up the next, and says so beside the other answers`, async () => {
        const { sent, aside, words, press } = draw([DROP, SIGN]);
        await press(`Skip`);
        expect(words()).toMatch(/^Needs you\s*Sign in to the registry\s*2\/2/u);
        expect([sent(), aside()]).toEqual([[], []]);
        await press(`Done`);
        expect(words()).toMatch(/^All answered\s*Skip · Done/u);
        await press(`Send 2 answers`);
        expect([sent(), aside()]).toEqual([[`${DROP.text}\n→ Skip.\n\n${SIGN.text}\n→ Done.`], [[`q1`, `q3`]]]);
    });

    it(`takes a skip back in the list, and asks it again`, async () => {
        const { words, open, press, pick } = draw([DROP, WHICH]);
        await press(`Skip`);
        await open();
        await pick(DROP, `Skip`);
        expect(words()).toContain(DROP.text);
    });

    it.each<[string, Parameters<typeof draw>[1]]>([
        [`an account that can send`, {}],
        [`one that cannot`, { servingState: { kind: `spent` } as AccountState }],
    ])(`takes questions all skipped off the record at the last press, sending nothing, on %s`, async (_why, on) => {
        const { chat, sent, answered, press } = draw([DROP, WHICH, EXCEL], on);
        await press(`Skip`);
        expect(answered()).toEqual([]);
        await press(`Skip`);
        expect(answered()).toEqual([{ q1: { pick: `skip`, words: `` }, q2: { pick: `skip`, words: `` } }]);
        expect([sent(), chat.draft.value]).toEqual([[], ``]);
        expect([DROP, WHICH].some((item) => isAnswered(leftAnswer(`c1`, item)))).toBe(false);
    });

    it(`takes questions all skipped in the list off the record where nothing can be sent now`, async () => {
        const { chat, aside, open, pick, pressListed } = draw([DROP, SIGN], { servingState: { kind: `spent` } as AccountState });
        await open();
        await pick(DROP, `Skip`);
        await pick(SIGN, `Skip`);
        await pressListed(`Skip 2`);
        expect([aside(), chat.draft.value]).toEqual([[[`q1`, `q3`]], ``]);
    });

    it(`lets an approval-card errand be handed back, rather than offering only You decide`, async () => {
        const { sent, aside, button, press } = draw([APPROVAL, EXCEL, PROGRESS]);
        expect(button(`You decide`)).toBeUndefined();
        await press(`You do it`);
        await press(`Send answer`);
        expect(sent()).toEqual([`${APPROVAL.text}\n→ You do it.`]);
        expect(aside()).toEqual([[APPROVAL.id]]);
    });

    it(`sends one question's answer at once when it is typed`, async () => {
        const { sent, say } = draw([WHICH]);
        await say(`the work one`);
        expect(sent()).toEqual([`${WHICH.text}\n→ the work one`]);
    });

    // As two lines, an offer taken up in one took the questions in the other off the record unanswered.
    it(`sends answers and offers as one message, naming the question it leaves open`, async () => {
        const { sent, aside, open, pick, pressListed, listedButton } = draw([DROP, SIGN, EXCEL, PROGRESS]);
        await open();
        expect(listedButton(`Send answer`)?.disabled).toBe(true);
        await pick(DROP, `No`);
        await pick(EXCEL, `Do it`);
        await pressListed(`Send 2 answers`);
        expect(sent()).toEqual([`${DROP.text}\n→ No.\n\n${SIGN.text}\n→ No answer yet.\n\nDo this too:\n- ${EXCEL.text}`]);
        expect(aside()).toEqual([[`q1`]]);
        expect([DROP, EXCEL].some((item) => isAnswered(leftAnswer(`c1`, item)))).toBe(false);
    });

    it(`sends from its list on Enter once every question has its answer, whatever is offered beside them`, async () => {
        const { sent, open, pick, fields } = draw([DROP, WHICH, EXCEL]);
        await open();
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
    it(`says what it could also do only once the questions have their answers, before the message goes`, async () => {
        const { words, press, listed, button } = draw([DROP, EXCEL, PROGRESS]);
        expect(words()).toMatch(/^Drop the old column\?\s*\+2/u);
        expect(words()).not.toContain(EXCEL.text);
        await press(`Yes`);
        expect(words()).toMatch(/Could also do\s*Stream the Excel export\s*\+1/u);
        expect(button(`Send answer`)?.disabled).toBe(false);
        await press(/^Could also do/u);
        expect(listed()).toContain(PROGRESS.text);
    });

    // A message takes the turn, and the answers given so far were lost with the questions: until 2026-12-28 still with one
    // question of several left on the line.
    it.each<[string, (line: ReturnType<typeof draw>) => Promise<void>]>([
        [`with every question answered`, ({ press }) => press(`Yes`)],
        [
            `once the list is closed again`,
            async ({ open, pick }) => {
                await open();
                await pick(DROP, `Yes`);
                await open();
            },
        ],
        [
            `in the open list`,
            async ({ open, pick }) => {
                await open();
                await pick(DROP, `Yes`);
            },
        ],
    ])(`puts its answers before a message sent %s, and takes them off the record`, async (_when, answer) => {
        const line = draw([DROP, EXCEL]);
        await answer(line);
        expect(line.carried(`and keep it short`)).toBe(`${DROP.text}\n→ Yes.\n\nand keep it short`);
        expect([line.aside(), isAnswered(leftAnswer(`c1`, DROP))]).toEqual([[[`q1`]], false]);
    });

    it(`says which question a message leaves open, once another has its answer`, async () => {
        const { carried, press } = draw([DROP, WHICH]);
        await press(`Yes`);
        expect(carried(`do the docs too`)).toBe(`${DROP.text}\n→ Yes.\n\n${WHICH.text}\n→ No answer yet.\n\ndo the docs too`);
    });

    it(`leaves a message as it is where nothing is answered yet, on the line or in the list`, async () => {
        const { carried, open, placeholder } = draw([DROP, WHICH]);
        expect(carried(`not now`)).toBe(`not now`);
        await open();
        expect([carried(`not now`), placeholder()]).toEqual([`not now`, undefined]);
    });

    it(`takes the words typed to the question with a press on one of its answers, and leaves a message in the box`, async () => {
        const typedTo = draw([DROP]);
        typedTo.typing(`keep the export though`);
        await typedTo.press(`Yes`);
        expect([typedTo.sent(), typedTo.chat.draft.value]).toEqual([[`${DROP.text}\n→ Yes. keep the export though`], ``]);
        const past = draw([DROP]);
        past.chat.draft.value = `do the docs too`;
        await past.press(`Yes`);
        expect([past.sent(), past.chat.draft.value]).toEqual([[`${DROP.text}\n→ Yes.`], `do the docs too`]);
    });

    it(`keeps words half typed to the question on the line in its own field as the list opens`, async () => {
        const { chat, open, typing, fields } = draw([DROP, WHICH]);
        typing(`only the old one`);
        await open();
        expect([chat.draft.value, leftAnswer(`c1`, DROP).words, fields().map(({ value }) => value)]).toEqual([``, `only the old one`, [`only the old one`, ``]]);
    });

    it(`takes a pick back when it is pressed again in the list, and asks it again`, async () => {
        const { words, open, press, pick } = draw([DROP, WHICH]);
        await press(`Yes`);
        await open();
        await pick(DROP, `Yes`);
        expect(isAnswered(leftAnswer(`c1`, DROP))).toBe(false);
        expect(words()).toContain(DROP.text);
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
