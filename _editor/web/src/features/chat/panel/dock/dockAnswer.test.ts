import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, effectScope, type EffectScope, nextTick, type Ref, ref, shallowRef } from "vue";
import type { PendingAsk } from "../../../../models/conversations/panel/pendingAsks";
import { conversationView } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { sandboxIs } from "../../../../testing/sandboxAnswering";
import { useDockAnswer } from "./dockAnswer";
import { createDock, type Dock, type DockAlong, type DockSeat, type DockWords } from "./dockSeats";

// What the words in the message box are to the question over it: its answer when they were begun under it, else a message.

const QUESTION: ChatMessage = {
    id: 1,
    role: `assistant`,
    text: ``,
    question: {
        requestId: `q1`,
        questions: [{ header: ``, question: `Which licence?`, multiSelect: false, options: [{ label: `MIT`, description: `` }] }],
        status: `pending`,
    },
};
const ASK: PendingAsk = {
    source: `card`,
    field: `question`,
    kind: `question`,
    key: `card:q1`,
    icon: `comments`,
    label: `Which licence?`,
    requestId: `q1`,
    message: QUESTION,
};
const PAYMENT: PendingAsk = { ...ASK, field: `paymentOffer`, kind: `other`, key: `card:p1`, requestId: `p1` };
const WORDS: DockWords = { placeholder: `Or answer`, hint: `Answers`, take: () => undefined };
const ALONG: DockAlong = { placeholder: `Add a note`, hint: `With your answers`, carry: (message) => message };

let scope: EffectScope;
let run = 0;
// Another box over the chat in `shown`, with the dock and the ask of one before it.
const reopen = (chat: Conversation, dock: Dock, selected: Ref<PendingAsk | undefined>, shown = shallowRef(chat)) =>
    scope.run(() =>
        useDockAnswer({
            view: { ...conversationView(computed(() => shown.value)), connected: computed(() => true) },
            dock,
            asks: { selected: computed(() => (shown.value === chat ? selected.value : undefined)) },
            taken: () => false,
            refocus: () => undefined,
        }),
    )!;
const box = () => {
    run += 1;
    const chat = new Conversation(`dock-answer-${run}`);
    const selected = ref<PendingAsk>();
    // The question the last reply asked that is on its line, where there is one.
    const asked = ref<string>();
    const land = ref(false);
    const taken = ref(false);
    /** Answers given on that line already, with or without a question left on it. */
    const given = ref<`some` | `all`>();
    scope = effectScope();
    const { dock, answer } = scope.run(() => {
        const made = createDock(() => chat.conversationId);
        const entry = (seat: DockSeat, tone: `ask` | `done`, label: string, words?: DockWords, along?: DockAlong) => ({
            seat,
            tone,
            about: [seat],
            icon: `circle` as const,
            label,
            words,
            along,
        });
        made.stand(() => (selected.value === undefined ? undefined : entry(`ask`, `ask`, selected.value.label)));
        made.stand(() => (asked.value === undefined ? undefined : entry(`asked`, `ask`, asked.value, given.value === `all` ? undefined : WORDS, given.value && ALONG)));
        made.stand(() => (land.value ? entry(`land`, `done`, `Ready to land`) : undefined));
        const view = { ...conversationView(computed(() => chat)), connected: computed(() => true) };
        return {
            dock: made,
            answer: useDockAnswer({
                view,
                dock: made,
                asks: { selected: computed(() => selected.value) },
                taken: () => taken.value,
                refocus: () => undefined,
            }),
        };
    })!;
    return {
        chat,
        /** The same chat's box, as a pane closed and opened again draws it. */
        reopened: () => reopen(chat, dock, selected),
        dock,
        answer,
        selected,
        asked,
        land,
        taken,
        given,
        /** A card arrives, up on the line. */
        ask: (): void => {
            chat.transcript.adopt([QUESTION]);
            selected.value = ASK;
        },
        /** Keystrokes of the reader's own. */
        type: (words: string): void => {
            chat.draft.value = words;
            answer.typed();
        },
    };
};
beforeEach(() => resetSandboxScope());
afterEach(() => {
    scope.stop();
    sandboxIs(`idle`);
});

describe(`a question the last reply asked`, () => {
    it(`takes the words typed under it, and has none for an empty box`, async () => {
        const { answer, dock, asked, type } = box();
        asked.value = `Drop the column?`;
        await nextTick();
        expect([answer.standing.value, answer.answering.value]).toEqual([WORDS, false]);
        type(`only the old one`);
        await nextTick();
        expect([answer.answering.value, dock.typing.value]).toEqual([true, `asked`]);
        type(``);
        await nextTick();
        expect([answer.answering.value, dock.typing.value]).toEqual([false, undefined]);
    });

    it.each<[string, (it: ReturnType<typeof box>) => void]>([
        [`words a press put in the box`, ({ chat }) => void (chat.draft.value = `Do this too`)],
        [`a slash command`, ({ type }) => type(`/usage`)],
        [
            `words the reader let go of`,
            ({ type, answer }) => {
                type(`later`);
                answer.read(`message`);
            },
        ],
        [
            `words for something else the box is armed for`,
            ({ type, taken }) => {
                taken.value = true;
                type(`as the agent`);
            },
        ],
        [
            `words begun under the question before it`,
            ({ type, asked }) => {
                type(`yes`);
                asked.value = `Which account?`;
            },
        ],
    ])(`leaves %s a message`, async (_what, act) => {
        const chat = box();
        chat.asked.value = `Drop the column?`;
        await nextTick();
        act(chat);
        await nextTick();
        expect(chat.answer.answering.value).toBe(false);
    });

    // The stopped turn's line stands only over an empty box, so the first word typed at a spent limit brought up the
    // question under it, and went out as its answer.
    it(`leaves words a message that were begun before it came up`, async () => {
        const { answer, asked, chat } = box();
        await nextTick();
        chat.draft.value = `T`;
        asked.value = `Drop the column?`;
        answer.typed();
        await nextTick();
        expect([answer.standing.value, answer.answering.value]).toEqual([WORDS, false]);
    });

    // 2026-12-28: such words were a message with no way to make them the answer.
    it(`can be answered with words that were there before it, and they can be a message again`, async () => {
        const { answer, dock, asked, type } = box();
        type(`only the old one`);
        expect(answer.either.value).toBe(false);
        asked.value = `Drop the column?`;
        await nextTick();
        expect([answer.either.value, answer.answering.value]).toEqual([true, false]);
        answer.read(`answer`);
        await nextTick();
        expect([answer.either.value, answer.answering.value, dock.typing.value]).toEqual([true, true, `asked`]);
        answer.read(`message`);
        expect([answer.either.value, answer.answering.value]).toEqual([true, false]);
    });

    it.each<[string, (it: ReturnType<typeof box>) => void]>([
        [`an empty box`, () => undefined],
        [`a slash command`, ({ type }) => type(`/usage`)],
        [
            `words the agent's voice has`,
            ({ type, taken }) => {
                taken.value = true;
                type(`as the agent`);
            },
        ],
    ])(`offers no other press for %s`, async (_what, act) => {
        const chat = box();
        chat.asked.value = `Drop the column?`;
        await nextTick();
        act(chat);
        await nextTick();
        expect(chat.answer.either.value).toBe(false);
    });

    it(`has its answers given so far go along with any message, whichever line stands, but a slash command`, async () => {
        const { answer, dock, asked, given, land, type } = box();
        asked.value = `Drop the column?`;
        expect(answer.along.value).toBeUndefined();
        given.value = `some`;
        expect([answer.along.value, answer.invite.value]).toEqual([ALONG, WORDS.placeholder]);
        given.value = `all`;
        expect([answer.standing.value, answer.invite.value]).toEqual([undefined, ALONG.placeholder]);
        land.value = true;
        dock.pick(`land`);
        expect([answer.along.value, answer.invite.value]).toEqual([ALONG, undefined]);
        type(`/compact`);
        expect(answer.along.value).toBeUndefined();
    });

    it(`takes the next words again once the box is emptied`, async () => {
        const { answer, asked, type } = box();
        asked.value = `Drop the column?`;
        await nextTick();
        type(`later`);
        answer.read(`message`);
        type(``);
        type(`yes`);
        expect(answer.answering.value).toBe(true);
    });
});

describe(`a card the turn waits on`, () => {
    it(`takes the words typed under it, until they are let go`, async () => {
        const { answer, dock, ask, type } = box();
        ask();
        await nextTick();
        type(`MIT, but only for the client`);
        await nextTick();
        expect([answer.askMessage.value?.question?.requestId, answer.typing.value, dock.typing.value]).toEqual([`q1`, true, `ask`]);
        answer.read(`message`);
        expect([answer.asMessage.value, answer.typing.value]).toEqual([true, false]);
    });

    // Pressed while the sandbox is away, an answer waits (heldPress.ts); let go, it must not go as one after all.
    it(`lets a press that waits go with the words`, async () => {
        const { answer, ask, type, chat } = box();
        const go = jest.fn();
        ask();
        sandboxIs(`away`);
        await nextTick();
        type(`MIT`);
        chat.held.hold(go);
        answer.read(`message`);
        sandboxIs(`online`);
        await nextTick();
        expect([go.mock.calls.length, chat.draft.value]).toEqual([0, `MIT`]);
    });

    // 2026-12-27: a follow-up half written when the agent stopped to ask went out as the answer.
    it(`leaves what was in the box when it came a message, for after it`, async () => {
        const { answer, ask, type } = box();
        type(`then do the docs`);
        await nextTick();
        ask();
        await nextTick();
        expect([answer.asMessage.value, answer.typing.value]).toEqual([true, false]);
        answer.read(`answer`);
        expect([answer.asMessage.value, answer.typing.value]).toEqual([false, true]);
    });

    // 2026-12-28: only a card that came while the chat was on screen left them a message.
    it(`leaves them one where it came while another chat was on screen, or the pane was closed`, async () => {
        const { chat, dock, ask, selected } = box();
        chat.draft.value = `then do the docs`;
        const shown = shallowRef(new Conversation(`dock-answer-elsewhere`));
        const moved = reopen(chat, dock, selected, shown);
        ask();
        await nextTick();
        shown.value = chat;
        await nextTick();
        expect([moved.asMessage.value, moved.typing.value, moved.either.value]).toEqual([true, false, true]);
        const closed = reopen(chat, dock, selected);
        expect([closed.asMessage.value, closed.typing.value]).toEqual([true, false]);
    });

    it(`keeps an answer half written one as the pane is closed and opened`, async () => {
        const { ask, type, reopened } = box();
        ask();
        await nextTick();
        type(`MIT`);
        expect(reopened().typing.value).toBe(true);
    });

    it(`takes a file put in the box under it, and words nobody typed`, async () => {
        const { answer, ask, chat } = box();
        ask();
        await nextTick();
        chat.attachments.value = [{ id: `f1`, name: `licence.txt`, path: `a/licence.txt`, status: `done`, progress: 100 }];
        expect(answer.typing.value).toBe(true);
        chat.attachments.value = [];
        chat.draft.value = `MIT`;
        expect(answer.typing.value).toBe(true);
    });

    it(`takes no words while another line is up, and has them back when it is`, async () => {
        const { answer, dock, ask, land, type } = box();
        land.value = true;
        ask();
        await nextTick();
        type(`MIT`);
        dock.pick(`land`);
        await nextTick();
        expect([answer.askMessage.value, answer.typing.value]).toEqual([undefined, false]);
        dock.pick(`ask`);
        await nextTick();
        expect([answer.typing.value, answer.asMessage.value]).toEqual([true, false]);
    });

    it(`takes no words while an ask that is no question is up`, () => {
        const { answer, ask, selected } = box();
        ask();
        selected.value = PAYMENT;
        expect(answer.askMessage.value).toBeUndefined();
    });

    it(`takes them where no line is drawn, being what the turn is parked on`, async () => {
        const { answer, ask, selected, type } = box();
        ask();
        selected.value = undefined;
        await nextTick();
        type(`MIT`);
        expect([answer.askMessage.value?.question?.requestId, answer.typing.value]).toEqual([`q1`, true]);
    });
});
