import { computed, type ComputedRef, reactive, watch, watchEffect } from "vue";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { AskDock } from "../asks/askDock";
import type { Dock, DockAlong, DockWords } from "./dockSeats";

// THE MESSAGE BOX IS WHERE A QUESTION OVER IT IS ANSWERED IN THE READER'S OWN WORDS, so no line of the dock needs a field.
// It answers the question that is up: with a payment or the land line up instead, words are a message, and where no line is
// drawn (the scratch pad's one-line bar) they go to the card the turn is parked on. One box for two things: which of them
// Enter does goes by when the words were begun, and the other is always one press away.
//
// | The question over the box                    | Words begun while it stood | Words already in the box when it came |
// | -------------------------------------------- | -------------------------- | ------------------------------------- |
// | A card the turn waits on (`askMessage`)      | Answer it                  | A message, for after                  |
// | One the last reply asked (the dock's `words`) | Answer it, if typed        | A message                             |
//
// BOTH PRESSES STAND AT THE BOX'S END WHILE THERE ARE WORDS (ComposerSendButtons), Answer and Send, the bright one in the
// corner being Enter's; Escape swaps them. A question that comes never changes what Enter was about to do, it only brings
// Answer up beside it. Until 2026-12-27 whatever was in the box answered a card, so a follow-up half written when the agent
// stopped to ask went out as its answer; for a day after, such words were a message with nothing on screen saying so and no
// way to make them the answer, while the way back from an answer was a button on the line. An emptied box starts over.

/** What the words in the box are, over a question. */
export type Reading = `answer` | `message`;

export interface DockAnswer {
    /** The card typed words answer, a question or a page: the one that is up, or with no line drawn the one waiting. */
    readonly askMessage: ComputedRef<ChatMessage | undefined>;
    /** The line whose question an empty box invites an answer to. */
    readonly standing: ComputedRef<DockWords | undefined>;
    /** The words in the box answer that line. */
    readonly answering: ComputedRef<boolean>;
    /** The words in the box are for after the card the turn waits on, not an answer to it. */
    readonly asMessage: ComputedRef<boolean>;
    /** An answer to either: what the hint under the box goes by. */
    readonly typing: ComputedRef<boolean>;
    /** There are words, and a question they could answer: both presses stand, and Escape swaps them. */
    readonly either: ComputedRef<boolean>;
    /** Answers given on a line and not sent yet, which the next message carries whatever it says. */
    readonly along: ComputedRef<DockAlong | undefined>;
    /** What an empty box says while the line that stands has a use for its words. */
    readonly invite: ComputedRef<string | undefined>;
    readonly read: (as: Reading) => void;
    /** A keystroke of the reader's own went in: only those begin an answer to a line, never words put there by a press or a recall. */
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

// What the words in each chat's box are, about which question; none is a message. For this window's life, so a chat left
// and come back to, or a pane closed and opened, keeps what its half-written words are, and a card that came meanwhile
// finds them the message they were.
const readings = reactive(new Map<string, { readonly key: string; readonly as: Reading }>());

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

    // A slash command and a file are for the chat, not for a line's question; so is anything the box is armed for.
    const slash = computed(() => draft.value.trimStart().startsWith(`/`));
    const own = computed(() => connected.value && editing.value === undefined && !taken());
    const line = computed(() => (dock.shown.value?.words === undefined ? undefined : dock.shown.value));
    const standing = computed(() => (own.value && attachments.value.length === 0 && askKey.value === undefined ? line.value?.words : undefined));
    // The question itself, not only the reply it came in: the next one of the same reply is not what the words are about.
    const lineKey = computed(() => (line.value === undefined ? undefined : `${line.value.about.join(` `)}/${line.value.label}`));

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
        [id, draft, staged],
        ([chat, now, holds], [before, was, held]) => {
            const here = chat === before;
            begunUnder = here && was?.trim() === `` && now.trim() !== `` ? onScreen : undefined;
            if (!holds) {
                readings.delete(chat);
            } else if (here && held === false && askKey.value !== undefined) {
                // A card takes whatever is put in the box while it is up, said, recalled or a file alone.
                readings.set(chat, { key: askKey.value, as: `answer` });
            }
        },
        { flush: `sync`, immediate: true },
    );

    const answers = (key: string | undefined): boolean => {
        const reading = readings.get(id.value);
        return key !== undefined && staged.value && reading?.as === `answer` && reading.key === key;
    };
    const answering = computed(() => standing.value !== undefined && !slash.value && answers(lineKey.value));
    const answersCard = computed(() => answers(askKey.value));
    const typing = computed(() => answering.value || answersCard.value);
    watchEffect(() => (dock.typing.value = answersCard.value ? `ask` : answering.value ? dock.shown.value?.seat : undefined));
    return {
        askMessage,
        standing,
        answering,
        asMessage: computed(() => askKey.value !== undefined && staged.value && !answersCard.value),
        typing,
        either: computed(() => own.value && staged.value && !slash.value && (askKey.value !== undefined || standing.value !== undefined)),
        along: computed(() => (slash.value ? undefined : dock.lines.value.find((entry) => entry.along !== undefined)?.along)),
        invite: computed(() => standing.value?.placeholder ?? (own.value && askKey.value === undefined ? dock.shown.value?.along?.placeholder : undefined)),
        read: (as) => {
            const key = askKey.value ?? lineKey.value;
            if (key !== undefined) {
                readings.set(id.value, { key, as });
            }
            // An answer already pressed, and waiting for a sandbox that is away, would still go as one.
            conversation.value.held.drop();
            refocus();
        },
        typed: () => {
            if (begunUnder !== undefined) {
                readings.set(id.value, { key: begunUnder, as: `answer` });
            }
            begunUnder = undefined;
        },
    };
};
