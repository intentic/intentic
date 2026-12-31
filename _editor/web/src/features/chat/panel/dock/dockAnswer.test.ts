import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, effectScope, type EffectScope, ref } from "vue";
import type { PendingAsk } from "../../../../models/conversations/panel/pendingAsks";
import { conversationView } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { dockBoxOf, useDockAnswer } from "./dockAnswer";
import { createDock, type DockAlong, type DockSeat } from "../../dock/dockSeats";
import type { PendingAttachment } from "../../drafts/useChatAttachments";

// What the message box is to the question over it: its reply, whenever the words in it were begun.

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
const REPLY = `Or reply`;
const ALONG: DockAlong = { hint: `With your answers`, uploading: false, store: undefined, carry: (text) => ({ text, files: [] }) };

let scope: EffectScope;
let run = 0;
const box = () => {
    run += 1;
    const chat = new Conversation(`dock-answer-${run}`);
    const selected = ref<PendingAsk>();
    // Whether the last reply asked something, and whether answers given on its line wait to go.
    const [asked, given, land, taken, said] = [ref(false), ref(false), ref(false), ref(false), ref(false)];
    scope = effectScope();
    const { dock, answer } = scope.run(() => {
        const made = createDock(() => chat.conversationId);
        const entry = (seat: DockSeat, tone: `ask` | `done`) => ({ seat, tone, about: [seat], icon: `circle` as const, label: seat });
        made.stand(() => (selected.value === undefined ? undefined : entry(`ask`, `ask`)));
        made.stand(() => (asked.value ? { ...entry(`asked`, `ask`), reply: REPLY, along: given.value ? ALONG : undefined } : undefined));
        made.stand(() => (land.value ? entry(`land`, `done`) : undefined));
        made.stand(() => (said.value ? entry(`command`, `done`) : undefined));
        return {
            dock: made,
            answer: useDockAnswer({
                view: { ...conversationView(computed(() => chat)), connected: computed(() => true) },
                dock: made,
                asks: { selected: computed(() => selected.value) },
                taken: () => taken.value,
            }),
        };
    })!;
    return {
        chat,
        dock,
        answer,
        selected,
        asked,
        given,
        land,
        taken,
        said,
        /** A card arrives, up on the line. */
        ask: (): void => {
            chat.transcript.adopt([QUESTION]);
            selected.value = ASK;
        },
    };
};
beforeEach(() => resetSandboxScope());
afterEach(() => scope.stop());

describe(`a question the last reply asked`, () => {
    // 2026-12-28: words begun before it stayed a message while the same words begun after were its answer.
    it.each([`before it`, `after it`])(`has words begun %s as its reply, and invites one in an empty box`, (when) => {
        const { answer, asked, chat } = box();
        expect([answer.replies.value, answer.invite.value]).toEqual([false, undefined]);
        if (when === `before it`) {
            chat.draft.value = `only the old one`;
        }
        asked.value = true;
        expect([answer.replies.value, answer.invite.value]).toEqual([true, REPLY]);
        chat.draft.value = `only the old one`;
        expect([answer.replies.value, answer.askMessage.value]).toEqual([true, undefined]);
    });

    it.each<[string, (it: ReturnType<typeof box>) => void]>([
        [`a slash command`, ({ chat }) => void (chat.draft.value = `/usage`)],
        [`words for something else the box is armed for`, ({ taken }) => void (taken.value = true)],
        [
            `words under another line`,
            ({ land, dock }) => {
                land.value = true;
                dock.pick(`land`);
            },
        ],
    ])(`has no reply in %s`, (_what, act) => {
        const chat = box();
        chat.asked.value = true;
        act(chat);
        expect(chat.answer.replies.value).toBe(false);
    });

    it(`has its answers given so far go along with any message, whichever line stands, but a slash command`, () => {
        const { answer, dock, asked, given, land, chat } = box();
        asked.value = true;
        expect(answer.along.value).toBeUndefined();
        given.value = true;
        expect(answer.along.value).toEqual(ALONG);
        land.value = true;
        dock.pick(`land`);
        expect([answer.along.value, answer.invite.value]).toEqual([ALONG, undefined]);
        chat.draft.value = `/compact`;
        expect(answer.along.value).toBeUndefined();
    });
});

describe(`a card the turn waits on`, () => {
    it(`is what the words in the box answer, there before it or not`, () => {
        const { answer, ask, chat } = box();
        chat.draft.value = `MIT, but only for the client`;
        ask();
        expect([answer.askMessage.value?.question?.requestId, answer.replies.value]).toEqual([`q1`, true]);
        // Its own words invite an answer (composerIntent.ts).
        expect(answer.invite.value).toBeUndefined();
    });

    it(`takes no words while another line is up, and has them back when it is`, () => {
        const { answer, dock, ask, land } = box();
        land.value = true;
        ask();
        dock.pick(`land`);
        expect([answer.askMessage.value, answer.replies.value]).toEqual([undefined, false]);
        dock.pick(`ask`);
        expect([answer.askMessage.value?.question?.requestId, answer.replies.value]).toEqual([`q1`, true]);
    });

    // 2026-12-31: what a command says back became a line of the dock, over the question rather than in its place.
    it(`has the words in the box as its answer with a command's own answer standing over it`, () => {
        const { answer, dock, ask, said } = box();
        ask();
        said.value = true;
        expect(dock.shown.value?.seat).toBe(`command`);
        expect([answer.askMessage.value?.question?.requestId, answer.replies.value]).toEqual([`q1`, true]);
    });

    it(`takes no words while an ask that is no question is up`, () => {
        const { answer, ask, selected } = box();
        ask();
        selected.value = PAYMENT;
        expect([answer.askMessage.value, answer.replies.value]).toEqual([undefined, false]);
    });

    it(`takes them where no line is drawn, being what the turn is parked on`, () => {
        const { answer, ask, selected } = box();
        ask();
        selected.value = undefined;
        expect([answer.askMessage.value?.question?.requestId, answer.replies.value]).toEqual([`q1`, true]);
    });
});

// 2026-12-30: "Yes" pressed over words in the box sent the answer alone, and the words were gone with it.
describe(`what a press on the line takes with it`, () => {
    const FILE: PendingAttachment = { id: `u1`, name: `shot.png`, path: `a/shot.png`, status: `done`, progress: 100 };
    const EDITED: ChatMessage = { id: 1, role: `user`, text: `original`, rewindIndex: 0 };

    it(`is whatever is in the box, words or a file`, () => {
        const { answer, chat } = box();
        expect(answer.rides.value).toBe(false);
        chat.draft.value = `but keep the old logo`;
        expect(answer.rides.value).toBe(true);
        chat.draft.value = ``;
        chat.attachments.value = [FILE];
        expect(answer.rides.value).toBe(true);
    });

    it.each<[string, (it: ReturnType<typeof box>) => void]>([
        [`a slash command`, ({ chat }) => void (chat.draft.value = `/usage`)],
        [`what the box is armed for`, ({ taken }) => void (taken.value = true)],
        [`words with a time of their own`, ({ chat }) => void (chat.sendLater.value = { kind: `at`, at: Date.now() + 60_000 })],
        [
            `an edit of an earlier message`,
            ({ chat }) => {
                chat.transcript.adopt([EDITED]);
                chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
            },
        ],
    ])(`is never %s`, (_what, act) => {
        const made = box();
        made.chat.draft.value = `but keep the old logo`;
        act(made);
        expect(made.answer.rides.value).toBe(false);
    });

    it(`has to wait while the box may not be sent, which an empty one never holds up`, () => {
        const { answer, chat } = box();
        const refusal = ref<string | undefined>(`Uploading`);
        const sends = { refusal: computed(() => refusal.value), submit: jest.fn(), answerWith: jest.fn(async () => true) };
        const under = dockBoxOf(answer, sends);
        expect(under.stuck.value).toBe(false);
        chat.draft.value = `see the shot`;
        expect(under.stuck.value).toBe(true);
        refusal.value = undefined;
        expect(under.stuck.value).toBe(false);
    });
});
