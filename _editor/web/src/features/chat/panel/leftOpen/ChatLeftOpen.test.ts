import "@intentic/testing/dom";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { LeftOpen, LeftOpenAnswer, LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, defineComponent, effectScope, h, nextTick, ref } from "vue";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// What a closing asked and offered is answered one question at a time on one line, or in any order in its list, and sent
// as one message.

const DROP: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` };
const WHICH: LeftOpenItem = { id: `q2`, kind: `owner`, asks: `open`, text: `Which account should it use?` };
const SIGN: LeftOpenItem = { id: `q3`, kind: `owner`, text: `Sign in to the registry` };
const EXCEL: LeftOpenItem = { id: `w1`, kind: `work`, text: `Stream the Excel export` };
const PROGRESS: LeftOpenItem = { id: `w2`, kind: `work`, text: `Show progress` };
const SUDO: LeftOpenItem = { id: `s1`, kind: `owner`, secret: true, text: `Give the sudo password for the worker` };
const BELL: LeftOpenItem = { id: `e1`, kind: `owner`, ends: true, text: `Turn on notifications in the app` };
const CACHE: LeftOpenItem = { id: `e2`, kind: `owner`, asks: `yes-no`, ends: true, text: `Should I also clear the caches?` };
const APPROVAL: LeftOpenItem = { id: `q4`, kind: `owner`, asks: `open`, text: `answer fawn-8r92's approval card for deleting its leftover test files on jurek` };

const card = ref<Partial<FleetAgent>>({});
const setAsideLeftOpen = jest.fn(async (_id: string, _held: LeftOpen, _answers: ReadonlyMap<string, LeftOpenAnswer>) => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ agentById: () => card.value, setBreakPolicy: async () => undefined, setAsideLeftOpen }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));

// The store, which names each value it is given after the question that asked for it.
const keepSecret = jest.fn(async (_given: { conversationId: string; asked: string; value: string }) => ({ name: `SUDO_PASSWORD` }));
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ needs: { keepSecret } }) }));

const { default: ChatLeftOpen } = await import("./ChatLeftOpen.vue");
const { default: ChatDock } = await import("../../dock/ChatDock.vue");
const { provideDock } = await import("../../dock/dockSeats");
type DockBox = import("../../dock/dockSeats").DockBox;
const { provideNeedsYou } = await import("../needsYou/needsYou");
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
    // The pane's half, which its dock's lines share (ChatPaneDock).
    const Lines = defineComponent(() => {
        const needs = provideNeedsYou(
            () => true,
            () => undefined,
        );
        return () => h(ChatDock, () => h(ChatLeftOpen, { needs }));
    });
    const Host = defineComponent(() => {
        dock = provideDock(() => `c1:${run}`);
        return () => h(Lines);
    });
    const element = mount(Host, {}, { provides: [provided(PANE_VIEW, view), provided(CHAT_SURFACE, { imageUrl: () => undefined, draftMessage })], plugins: [counting, (app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() })] });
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
        buttonsOf: (item: LeftOpenItem) => buttons(rowOf(item)).map(named),
        keyOn: (item: LeftOpenItem): boolean => buttons(rowOf(item)).some((button) => named(button) === `Give as secret`),
        fields: () => [...list().querySelectorAll(`textarea`)],
        /** The field that is up on the line or in the list, typed into as a reader does. */
        type: async (field: HTMLInputElement | HTMLTextAreaElement | null, typed: string): Promise<void> => {
            field!.value = typed;
            field!.dispatchEvent(new Event(`input`, { bubbles: true }));
            await nextTick();
        },
        masked: () => element.querySelector<HTMLInputElement>(`[data-answer-secret] input`),
        /** What an empty message box says under the line. */
        placeholder: () => dock.shown.value?.reply,
        /** A message from the box, as it goes out. */
        carried: (message: string): string => dock.lines.value.find((line) => line.along !== undefined)?.along?.carry(message).text ?? message,
        /** Stores the secrets such a message takes with it first; undefined where it takes none. */
        stores: async (): Promise<boolean | undefined> => dock.shown.value?.along?.store?.(),
        carryHint: () => dock.shown.value?.along?.hint,
        dock: () => dock,
        /** Words in the message box under the line, which its own send puts after the line's answers as the composer does (composerSend.ts). */
        write: async (words: string, { stuck = false } = {}): Promise<void> => {
            chat.draft.value = words;
            const send = async (): Promise<void> => {
                const along = dock.lines.value.find((line) => line.along !== undefined)?.along;
                if ((await along?.store?.()) === false) {
                    return;
                }
                const text = chat.draft.value;
                chat.draft.value = ``;
                void chat.turn.say(along?.carry(text).text ?? text, []);
            };
            dock.box.value = {
                rides: computed(() => chat.draft.value !== ``),
                stuck: computed(() => stuck),
                send: () => void send(),
                answer: async () => true,
            } satisfies DockBox;
            await nextTick();
        },
    };
};

/** Whatever a press set off has run its course. */
const settled = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await new Promise((done) => setTimeout(done, 0));
    }
};

beforeEach(() => {
    setAsideLeftOpen.mockClear();
    forgetLeftAnswers(`c1`, [DROP, WHICH, SIGN, EXCEL, PROGRESS, SUDO, BELL, CACHE, APPROVAL]);
    keepSecret.mockClear();
    localStorage.clear();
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
        await pressListed(`Send`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n\nNot needed:\n- ${PROGRESS.text}`]);
        expect(aside()).toEqual([[`w2`]]);
        // With how it was answered, so the next closing that mentions it does not offer it again.
        expect(answered()).toEqual([{ w2: { pick: `skip`, words: `` } }]);
    });

    it(`shows the actual selection after closing the list, even if it wasn't the first offer`, async () => {
        const { words, open, pick, press, sent } = draw([EXCEL, PROGRESS]);
        await open();
        await pick(PROGRESS, `Do it`);
        await open();
        expect(words()).toContain(`Do it · Show progress`);
        expect(words()).not.toContain(EXCEL.text);
        await press(`Send`);
        expect(sent()).toEqual([`Do this too:\n- ${PROGRESS.text}`]);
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
        await pressListed(`Send`);
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text} → only the big ones`]);
    });

    it.each([[`now`, `summary`], [undefined, undefined]] as const)(`open a fresh session where one pays (%s)`, async (freshPays, way) => {
        const attention = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false } as FleetAgent["attention"];
        const { chat, press } = draw([EXCEL], { card: { status: `ready`, attention, updatedAt: 0, ...(freshPays === undefined ? {} : { freshPays }) } });
        chat.draft.value = `half a thought`;
        await press(`Do it`);
        expect([chat.nextWay.value, chat.draft.value]).toEqual([way, `half a thought`]);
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
        const { sent, aside, words, press, placeholder, button } = draw([DROP, WHICH]);
        expect(words()).toMatch(/^Drop the old column\?\s*1\/2/u);
        expect(words()).not.toContain(WHICH.text);
        await press(`Yes`);
        expect(words()).toMatch(/^Which account should it use\?\s*2\/2/u);
        expect([sent(), button(`Send 2 answers`)]).toEqual([[], undefined]);
        // No field on the line: the message box under it is the field.
        expect(placeholder()).toBe(`Or reply in your own words…`);
        await press(`You decide`);
        expect(words()).toMatch(/^All answered\s*Yes · You decide/u);
        expect(placeholder()).toBe(`Add a note to your answers…`);
        await press(`Send 2 answers`);
        expect([sent(), aside()]).toEqual([[`${DROP.text}\n→ Yes.\n\n${WHICH.text}\n→ You decide.`], [[`q1`, `q2`]]]);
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

    // 2026-12-30: "Done" to a step nothing followed from opened a turn that only looked whether it was.
    it.each([
        [BELL, `Done`, `done`],
        [CACHE, `No`, `no`],
    ] as const)(`takes $text off the record at "%s", with nothing sent`, async (item, label, pick) => {
        const { chat, sent, answered, press } = draw([item], { servingState: { kind: `spent` } as AccountState });
        await press(label);
        expect(answered()).toEqual([{ [item.id]: { pick, words: `` } }]);
        expect([sent(), chat.draft.value]).toEqual([[], ``]);
    });

    it(`says before the press that Done sends the agent on, where it waits for the step`, async () => {
        const { sent, press, button } = draw([SIGN]);
        expect(button(`Done`)).toBeUndefined();
        await press(`Done, go on`);
        expect(sent()).toEqual([`${SIGN.text}\n→ Done.`]);
        const { press: agree, sent: said } = draw([CACHE]);
        await agree(`Yes`);
        expect(said().at(-1)).toBe(`${CACHE.text}\n→ Yes.`);
    });

    it(`settles several at the last press, leaving the offers, and sends them where one is for the agent`, async () => {
        const quiet = draw([BELL, CACHE, EXCEL]);
        await quiet.press(`Done`);
        expect(quiet.aside()).toEqual([]);
        await quiet.press(`No`);
        expect([quiet.sent(), quiet.aside()]).toEqual([[], [[`e1`, `e2`]]]);
        const told = draw([BELL, DROP]);
        await told.press(`Done`);
        await told.press(`No`);
        await told.press(`Send 2 answers`);
        expect(told.sent()).toEqual([`${BELL.text}\n→ Done.\n\n${DROP.text}\n→ No.`]);
    });

    it(`names the list's press for what it does with answers that only settle`, async () => {
        const { sent, aside, open, pick, listed, element } = draw([BELL, CACHE, EXCEL]);
        await open();
        await pick(BELL, `Done`);
        await pick(CACHE, `No`);
        await pick(EXCEL, `Skip`);
        expect(listed()).toMatch(/Done$/u);
        [...element.querySelectorAll<HTMLElement>(`[data-left-open-list] button`)].at(-1)!.click();
        await nextTick();
        expect([sent(), aside()]).toEqual([[], [[`e1`, `e2`, `w1`]]]);
    });

    it(`lets an approval-card errand be handed back, rather than offering only You decide`, async () => {
        const { sent, aside, button, press } = draw([APPROVAL, EXCEL, PROGRESS]);
        expect(button(`You decide`)).toBeUndefined();
        await press(`You do it`);
        await press(`Send answer`);
        expect(sent()).toEqual([`${APPROVAL.text}\n→ You do it.`]);
        expect(aside()).toEqual([[APPROVAL.id]]);
    });

    // As two lines, an offer taken up in one took the questions in the other off the record unanswered.
    it(`sends answers and offers as one message, naming the question it leaves open`, async () => {
        const { sent, aside, open, pick, pressListed, listedButton } = draw([DROP, SIGN, EXCEL, PROGRESS]);
        await open();
        expect(listedButton(`Send answer`)?.disabled).toBe(true);
        await pick(DROP, `No`);
        await pick(EXCEL, `Do it`);
        await pressListed(`Send`);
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

    it(`offers only untouched work beside a summary of the answers about to go out`, async () => {
        const { words, open, pick, press, sent } = draw([DROP, EXCEL, PROGRESS]);
        await press(`Yes`);
        await open();
        await pick(EXCEL, `Do it`);
        await open();
        expect(words()).toContain(`Yes · Do it · Stream the Excel export`);
        expect(words()).not.toContain(`All answered`);
        expect(words()).toMatch(/Could also do\s*Show progress/u);
        await open();
        await pick(PROGRESS, `Skip`);
        await open();
        expect(words()).not.toContain(`Could also do`);
        await press(`Send`);
        expect(sent()).toEqual([`${DROP.text}\n→ Yes.\n\nDo this too:\n- ${EXCEL.text}\n\nNot needed:\n- ${PROGRESS.text}`]);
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
        expect(line.carryHint()).toBeUndefined();
        await answer(line);
        expect(line.carryHint()).toBe(`Send with your answers`);
        expect(line.carried(`and keep it short`)).toBe(`${DROP.text}\n→ Yes.\n\nand keep it short`);
        expect([line.aside(), isAnswered(leftAnswer(`c1`, DROP))]).toEqual([[[`q1`]], false]);
    });

    // "The work one" says nothing of which question of several it is about, and the line showed only one.
    it(`quotes the question a message was written under while several stand, and none where it is the only one left`, async () => {
        const first = draw([DROP, WHICH, SIGN]);
        expect(first.carried(`only the old one`)).toBe(`> ${DROP.text}\n\nonly the old one`);
        await first.press(`Yes`);
        // The other one left goes unnamed: said to have no answer, words that did answer it would be taken for none.
        expect(first.carried(`the work one`)).toBe(`${DROP.text}\n→ Yes.\n\n> ${WHICH.text}\n\nthe work one`);
        const last = draw([DROP, WHICH]);
        await last.press(`Yes`);
        expect(last.carried(`the work one`)).toBe(`${DROP.text}\n→ Yes.\n\nthe work one`);
        // With all of them open to read, none is the one before the reader.
        const all = draw([DROP, WHICH]);
        await all.open();
        expect(all.carried(`1. yes 2. the work one`)).toBe(`1. yes 2. the work one`);
    });

    it(`sends the reader's words as they are to a lone question, and quotes none while another line stands`, () => {
        expect(draw([DROP, EXCEL]).carried(`not now`)).toBe(`not now`);
        const { carried, dock } = draw([DROP, WHICH]);
        const scope = effectScope();
        scope.run(() => dock().stand(() => ({ seat: `land`, tone: `done`, about: [`land`], icon: `check`, label: `Ready to land` })));
        dock().pick(`land`);
        expect(carried(`do the docs`)).toBe(`do the docs`);
        scope.stop();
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

// 2026-12-30: "Yes" pressed over words in the box sent the answer alone, and the words were gone with it.
describe(`with words in the message box`, () => {
    const WORDS = `but keep the old logo`;

    it(`sends them with the answer to the one thing asked, as one message, and says so`, async () => {
        const { chat, sent, aside, press, write } = draw([DROP]);
        await write(WORDS);
        await press(`Yes`);
        await settled();
        expect([sent(), aside(), chat.draft.value]).toEqual([[`${DROP.text}\n→ Yes.\n\n${WORDS}`], [[`q1`]], ``]);
    });

    it(`keeps them in the box while answers are only being given, and sends them with the last press`, async () => {
        const { chat, sent, press, write } = draw([DROP, WHICH]);
        await write(WORDS);
        await press(`No`);
        await press(`You decide`);
        expect([sent(), chat.draft.value]).toEqual([[], WORDS]);
        await press(`Send 2 answers`);
        await settled();
        expect([sent(), chat.draft.value]).toEqual([[`${DROP.text}\n→ No.\n\n${WHICH.text}\n→ You decide.\n\n${WORDS}`], ``]);
    });

    it(`leaves them where they are at a press that tells the agent nothing`, async () => {
        const { chat, sent, aside, open, pick, pressListed, write } = draw([EXCEL, PROGRESS]);
        await write(WORDS);
        await open();
        await pick(EXCEL, `Skip`);
        await pressListed(`Skip 1`);
        await settled();
        expect([sent(), aside(), chat.draft.value]).toEqual([[], [[`w1`]], WORDS]);
    });

    // Alone, "Done" to a thing of the reader's own to do ends there and starts no turn.
    it(`tells the agent an answer that would otherwise have ended there`, async () => {
        const alone = draw([BELL]);
        await alone.press(`Done`);
        await settled();
        expect([alone.sent(), alone.aside()]).toEqual([[], [[`e1`]]]);
        setAsideLeftOpen.mockClear();
        const { sent, aside, press, write } = draw([BELL]);
        await write(WORDS);
        await press(`Done, go on`);
        await settled();
        expect([sent(), aside()]).toEqual([[`${BELL.text}\n→ Done.\n\n${WORDS}`], [[`e1`]]]);
    });

    it(`takes up every offer with them`, async () => {
        const { sent, press, write } = draw([EXCEL, PROGRESS]);
        await write(WORDS);
        await press(`Do all`);
        await settled();
        expect(sent()).toEqual([`Do this too:\n- ${EXCEL.text}\n- ${PROGRESS.text}\n\n${WORDS}`]);
    });

    it(`stores a secret once, and sends its reference with them`, async () => {
        const { sent, masked, type, press, write } = draw([SUDO]);
        await write(WORDS);
        await type(masked(), `hunter2`);
        await press(`Send answer`);
        await settled();
        expect(keepSecret).toHaveBeenCalledTimes(1);
        expect(sent()).toEqual([`${SUDO.text}\n→ {{${`secret:SUDO_PASSWORD`}}}\n\n${WORDS}`]);
    });

    it(`waits with them where the box may not be sent yet, and only at a press that would take them`, async () => {
        const one = draw([DROP]);
        await one.write(WORDS, { stuck: true });
        expect([one.button(`Yes`)?.disabled, one.button(`No`)?.disabled]).toEqual([true, true]);
        const several = draw([DROP, WHICH]);
        await several.write(WORDS, { stuck: true });
        expect(several.button(`Yes`)?.disabled).toBe(false);
        await several.press(`Yes`);
        await several.press(`You decide`);
        expect(several.button(`Send 2 answers`)?.disabled).toBe(true);
    });
});

// 2026-12-28: "provide the sudo password" had a Done and a You do it, and was answered "I'll give that as secret".
describe(`where a secret is the answer`, () => {
    const REFERENCE = [`{{`, `secret:SUDO_PASSWORD}}`].join(``);

    it(`takes it masked on the line, stores it, and sends its reference alone`, async () => {
        const { chat, sent, aside, masked, placeholder, type, press, button } = draw([SUDO]);
        // What is typed into the message box is a message.
        expect(placeholder()).toBeUndefined();
        expect([masked()?.type, button(`Done`), button(`You do it`), button(`Send answer`)?.disabled]).toEqual([`password`, undefined, undefined, true]);
        await type(masked(), ` hunter2 `);
        expect(Object.values({ ...localStorage }).join(` `)).not.toContain(`hunter2`);
        await press(`Send answer`);
        await settled();
        expect(keepSecret.mock.calls.map(([given]) => given)).toEqual([{ conversationId: `c1`, asked: SUDO.text, value: `hunter2` }]);
        expect([sent(), aside(), chat.draft.value]).toEqual([[`${SUDO.text}\n→ ${REFERENCE}`], [[`s1`]], ``]);
    });

    it(`keeps one of several for the one message, and says none of it on the line`, async () => {
        const { sent, words, masked, type, press } = draw([SUDO, DROP]);
        await type(masked(), `hunter2`);
        // Typed is not given: the next question comes with the press.
        expect(words()).toContain(SUDO.text);
        await press(`Next`);
        expect(words()).toContain(DROP.text);
        await press(`Yes`);
        expect(words()).toMatch(/^All answered\s*•••• · Yes/u);
        expect(keepSecret).not.toHaveBeenCalled();
        await press(`Send 2 answers`);
        await settled();
        expect(sent()).toEqual([`${SUDO.text}\n→ ${REFERENCE}\n\n${DROP.text}\n→ Yes.`]);
    });

    it(`sends nothing when it cannot be stored, says why, and stores it on the next press`, async () => {
        keepSecret.mockRejectedValueOnce(new Error(`the store is read-only`));
        const { sent, aside, masked, type, press, words } = draw([SUDO]);
        await type(masked(), `hunter2`);
        await press(`Send answer`);
        await settled();
        expect([sent(), aside(), masked()?.value]).toEqual([[], [], `hunter2`]);
        expect(words()).toContain(`Couldn't store the secret`);
        await press(`Send answer`);
        await settled();
        expect(sent()).toEqual([`${SUDO.text}\n→ ${REFERENCE}`]);
    });

    it(`says on the line why one of several could not be stored, with every answer still there`, async () => {
        keepSecret.mockRejectedValueOnce(new Error(`the store is read-only`));
        const { sent, words, masked, type, press } = draw([SUDO, DROP, EXCEL]);
        await type(masked(), `hunter2`);
        await press(`Next`);
        await press(`Yes`);
        await press(`Send 2 answers`);
        await settled();
        expect(sent()).toEqual([]);
        expect(words()).toMatch(/^All answered\s*•••• · Yes.*Couldn't store the secret/u);
        await press(`Send 2 answers`);
        await settled();
        expect(sent()).toHaveLength(1);
    });

    it(`goes along with another message once it is stored, as its reference`, async () => {
        const { type, masked, press, carried, stores, words, answered } = draw([SUDO, DROP]);
        await type(masked(), `hunter2`);
        await press(`Next`);
        keepSecret.mockRejectedValueOnce(new Error(`the store is full`));
        expect(await stores()).toBe(false);
        await nextTick();
        // The next question is up, so the line itself says why nothing went.
        expect(words()).toContain(`Couldn't store the secret`);
        expect(await stores()).toBe(true);
        expect(await stores()).toBeUndefined();
        const message = carried(`do the docs too`);
        expect(message).toBe(`${SUDO.text}\n→ ${REFERENCE}\n\ndo the docs too`);
        expect(JSON.stringify(answered())).not.toContain(`hunter2`);
    });

    // The question leaves with the turn, and what was typed for it would have gone with it.
    it(`goes along typed and not pressed too, with no other question quoted as the one the message is about`, async () => {
        const { type, masked, carried, stores } = draw([SUDO, DROP, WHICH]);
        await type(masked(), `hunter2`);
        expect(await stores()).toBe(true);
        expect(carried(`the staging one`)).toBe(`${SUDO.text}\n→ ${REFERENCE}\n\nthe staging one`);
        // Spent by going out: the next message is under the first question still held, with no answer before it.
        expect(carried(`and the docs`)).toBe(`> ${SUDO.text}\n\nand the docs`);
    });

    it(`keeps one half typed on the line in its row as the list opens`, async () => {
        const { masked, type, open } = draw([SUDO, DROP]);
        await type(masked(), `hunt`);
        await open();
        expect(masked()?.value).toBe(`hunt`);
    });

    it(`takes one for a question asked in words, by the key on its line`, async () => {
        const { sent, masked, type, press } = draw([WHICH]);
        expect(masked()).toBeNull();
        await press(`Give as secret`);
        await type(masked(), `hunter2`);
        await press(`Send answer`);
        await settled();
        expect(sent()).toEqual([`${WHICH.text}\n→ ${REFERENCE}`]);
    });

    it(`has a key on the row of a question that asks for one, and of one half typed on the line, which goes back to words`, async () => {
        const { masked, type, press, open, pick, keyOn } = draw([WHICH, SUDO, DROP]);
        await press(`Give as secret`);
        await type(masked(), `hunt`);
        await open();
        expect([WHICH, SUDO].map(keyOn)).toEqual([true, true]);
        await pick(WHICH, `Give as secret`);
        expect([leftAnswer(`c1`, WHICH).secret, keyOn(WHICH)]).toEqual([undefined, true]);
    });
});

// 2026-12-30: a key and a paperclip came up beside a row's field while it had the caret, which narrowed it and wrapped its words anew.
describe(`a row's field for words`, () => {
    const carrying = (kind: `paste` | `drop`, name: string): Event => {
        const event = new Event(kind, { bubbles: true, cancelable: true });
        const file = new File([`bytes`], name);
        const carried = { files: [file], items: [{ kind: `file`, webkitGetAsEntry: () => null, getAsFile: () => file }], types: [`Files`] };
        Object.defineProperty(event, kind === `paste` ? `clipboardData` : `dataTransfer`, { value: carried });
        return event;
    };

    it(`has the answers beside it and nothing else, with the caret in it or not`, async () => {
        const { open, fields, buttonsOf } = draw([WHICH, DROP]);
        await open();
        const [field] = fields();
        expect(buttonsOf(WHICH)).toEqual([`You decide`, `Skip`]);
        field!.focus();
        await nextTick();
        expect(buttonsOf(WHICH)).toEqual([`You decide`, `Skip`]);
    });

    it.each([`paste`, `drop`] as const)(`takes a file by %s, as part of its answer`, async (kind) => {
        const { open, fields, buttonsOf } = draw([WHICH, DROP]);
        await open();
        fields()[0]!.dispatchEvent(carrying(kind, `shot.png`));
        await settled();
        expect(leftAnswer(`c1`, WHICH).files?.map(({ name }) => name)).toEqual([`shot.png`]);
        expect(buttonsOf(WHICH)).not.toEqual([`You decide`, `Skip`]);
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
        chat.queue.hear({ revision: 1, items: [{ id: `m1`, text: `Do this too:\n- ${EXCEL.text}`, voice: `person`, queuedAt: 0, revision: 1 }] });
        await nextTick();
        expect(words()).toContain(PROGRESS.text);
        expect(words()).not.toContain(EXCEL.text);
        chat.queue.hear({ revision: 2, items: [{ id: `m1`, text: both, voice: `person`, queuedAt: 0, revision: 2 }] });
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
