import { computed, type ComputedRef, reactive, watch, watchEffect } from "vue";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { AskDock } from "../asks/askDock";
import type { Dock, DockWords } from "./dockSeats";

// THE MESSAGE BOX IS WHERE A QUESTION OVER IT IS ANSWERED IN THE READER'S OWN WORDS, so no line of the dock needs a field.
// It answers the question that is up: with a payment or the land line up instead, words are a message, and where no line is
// drawn (the scratch pad's one-line bar) they go to the card the turn is parked on. One box for two things has to know which it holds, and it goes by
// when the words were begun:
//
// | The question over the box                    | Words begun while it stood | Words already in the box when it came |
// | -------------------------------------------- | -------------------------- | ------------------------------------- |
// | A card the turn waits on (`askMessage`)      | Answer it                  | A message, for after                  |
// | One the last reply asked (the dock's `words`) | Answer it, if typed        | A message                             |
//
// Until 2026-12-27 whatever was in the box answered a card, so a follow-up half written when the agent stopped to ask went
// out as its answer. Either way the line says so while there are words (ChatDockInstead), and its press, or Escape, makes
// them a message. An emptied box starts over.

export interface DockAnswer {
    /** The card typed words answer, a question or a page: the one that is up, or with no line drawn the one waiting. */
    readonly askMessage: ComputedRef<ChatMessage | undefined>;
    /** The line whose question an empty box invites an answer to. */
    readonly standing: ComputedRef<DockWords | undefined>;
    /** The words in the box answer that line. */
    readonly answering: ComputedRef<boolean>;
    /** The words in the box are for after the card the turn waits on, not an answer to it. */
    readonly asMessage: ComputedRef<boolean>;
    /** Either: what the hint under the box and Escape go by. */
    readonly typing: ComputedRef<boolean>;
    readonly letGo: () => void;
    /** A keystroke of the reader's own went in: only those begin an answer, never words put there by a press or a recall. */
    readonly typed: () => void;
}

export interface DockAnswerHost {
    readonly view: Pick<
        ConversationView,
        "conversation" | "draft" | "attachments" | "staged" | "connected" | "editing" | "ending" | "pendingAskMessage"
    >;
    readonly dock: Dock;
    readonly asks: Pick<AskDock, "selected">;
    /** Whether something else has the box: the agent's voice, a workflow or a loop the next message goes through. */
    readonly taken: () => boolean;
    /** Puts the caret back in the box. */
    readonly refocus: () => void;
}

/** What the words in one chat's box are, about which question. */
interface Held {
    readonly key: string;
    readonly as: "answer" | "message";
}

const upMessage = ({ view, dock, asks }: Pick<DockAnswerHost, "view" | "dock" | "asks">): ChatMessage | undefined => {
    const waiting = view.ending.value === undefined ? view.pendingAskMessage.value : undefined;
    const up = dock.shown.value;
    if (waiting === undefined || up === undefined) {
        return waiting;
    }
    const ask = up.seat === `ask` ? asks.selected.value : undefined;
    return ask?.source === `card` && (ask.field === `question` || ask.field === `pageAsk`) ? ask.message : undefined;
};

export const useDockAnswer = ({ view, dock, asks, taken, refocus }: DockAnswerHost): DockAnswer => {
    const { conversation, draft, attachments, staged, connected, editing } = view;
    const id = computed(() => conversation.value.conversationId);
    const askMessage = computed(() => upMessage({ view, dock, asks }));
    const askKey = computed(() => askMessage.value?.question?.requestId ?? askMessage.value?.pageAsk?.requestId);
    // By chat, so a tab switched away from keeps what its half-written words are.
    const held = reactive(new Map<string, Held>());

    // A slash command and a file are for the chat, not for the question; so is anything the box is armed for.
    const free = computed(() => connected.value && editing.value === undefined && attachments.value.length === 0 && !taken());
    const line = computed(() => (dock.shown.value?.words === undefined ? undefined : dock.shown.value));
    const standing = computed(() => (free.value && askKey.value === undefined ? line.value?.words : undefined));
    // The question itself, not only the reply it came in: the next one of the same reply is not what the words are about.
    const lineKey = computed(() => (line.value === undefined ? undefined : `${line.value.about.join(` `)}/${line.value.words?.about ?? line.value.label}`));

    // The question the reader saw as they began: typing itself can bring another up (a stopped turn's line gives way to the
    // first word), and that one was not what they were answering.
    let onScreen: string | undefined;
    watch(
        () => askKey.value ?? (standing.value === undefined ? undefined : lineKey.value),
        (key) => (onScreen = key),
        { flush: `post`, immediate: true },
    );
    let begunUnder: string | undefined;
    watch(
        [id, draft],
        ([chat, now], [before, was]) => {
            begunUnder = chat === before && was.trim() === `` && now.trim() !== `` ? onScreen : undefined;
            if (now.trim() === ``) {
                held.delete(chat);
            }
        },
        { flush: `sync` },
    );
    watch([id, askKey], ([chat, key], [before]) => {
        // One that was only out of sight keeps the words begun under it.
        if (chat === before && key !== undefined && staged.value && held.get(chat)?.key !== key) {
            held.set(chat, { key, as: `message` });
        }
    });

    const own = computed(() => held.get(id.value));
    const answering = computed(
        () =>
            standing.value !== undefined &&
            staged.value &&
            !draft.value.trimStart().startsWith(`/`) &&
            own.value?.as === `answer` &&
            own.value.key === lineKey.value,
    );
    const asMessage = computed(() => askKey.value !== undefined && own.value?.as === `message` && own.value.key === askKey.value);
    const answersCard = computed(() => askKey.value !== undefined && staged.value && !asMessage.value);
    const letGo = (): void => {
        const key = askKey.value ?? lineKey.value;
        if (key !== undefined) {
            held.set(id.value, { key, as: `message` });
        }
        // An answer already pressed, and waiting for a sandbox that is away, would still go as one.
        conversation.value.held.drop();
        refocus();
    };
    watchEffect(() => {
        dock.typing.value = answersCard.value ? `ask` : answering.value ? dock.shown.value?.seat : undefined;
        dock.letGo.value = letGo;
    });
    return {
        askMessage,
        standing,
        answering,
        asMessage,
        typing: computed(() => answering.value || answersCard.value),
        letGo,
        typed: () => {
            if (begunUnder !== undefined) {
                held.set(id.value, { key: begunUnder, as: `answer` });
            }
            begunUnder = undefined;
        },
    };
};
