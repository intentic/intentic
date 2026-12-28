import { computed, type ComputedRef } from "vue";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { AskDock } from "../asks/askDock";
import type { Dock, DockAlong } from "./dockSeats";

// THE MESSAGE BOX IS WHERE A QUESTION OVER IT IS ANSWERED IN THE READER'S OWN WORDS, so no line of the dock needs a field.
// ONE SEND, AND NOTHING TO CHOOSE: whatever is in the box goes at the press as the reader's reply to the agent that asked,
// and which question it answers, or whether it says something else besides, is the agent's to read.
//
// | The question over the box                      | What the words in the box do                                          |
// | ---------------------------------------------- | --------------------------------------------------------------------- |
// | A card the turn waits on (`askMessage`)        | Answer it, and the turn goes on                                       |
// | One the last reply asked (the dock's `reply`)  | Go as the next message, with what was answered on the line (`along`)  |
//
// Only what is on screen counts, never when the words were begun. For a day (2026-12-27) words begun under a question were
// its answer and older ones a message, which nothing on screen said; then both presses stood at the box's end, Answer and
// Send, and the owner turned that down (2026-12-28): it asked at every message what people answer and add to in one breath.
// With a payment or the land line up instead, words are an ordinary message, and where no line is drawn (the scratch pad's
// one-line bar) they go to the card the turn is parked on.

export interface DockAnswer {
    /** The card the words in the box answer, a question or a page: the one that is up, or with no line drawn the one waiting. */
    readonly askMessage: ComputedRef<ChatMessage | undefined>;
    /** A question stands over the box, so what is sent is the reply to it: the send button says so. */
    readonly replies: ComputedRef<boolean>;
    /** What the next message takes with it from the line of what the last reply asked. */
    readonly along: ComputedRef<DockAlong | undefined>;
    /** What an empty box says under such a line. */
    readonly invite: ComputedRef<string | undefined>;
}

export interface DockAnswerHost {
    readonly view: Pick<ConversationView, "draft" | "connected" | "editing" | "ending" | "pendingAskMessage">;
    readonly dock: Pick<Dock, "lines" | "shown">;
    readonly asks: Pick<AskDock, "selected">;
    /** Whether something else has the box: the agent's voice, a workflow or a loop the next message goes through. */
    readonly taken: () => boolean;
}

const upMessage = ({ view, dock, asks }: DockAnswerHost): ChatMessage | undefined => {
    const waiting = view.ending.value === undefined ? view.pendingAskMessage.value : undefined;
    const up = dock.shown.value;
    if (waiting === undefined || up === undefined) {
        return waiting;
    }
    const ask = up.seat === `ask` ? asks.selected.value : undefined;
    return ask?.source === `card` && (ask.field === `question` || ask.field === `pageAsk`) ? ask.message : undefined;
};

export const useDockAnswer = (host: DockAnswerHost): DockAnswer => {
    const { draft, connected, editing } = host.view;
    const askMessage = computed(() => upMessage(host));
    const own = computed(() => connected.value && editing.value === undefined && !host.taken());
    // A slash command is for the chat, not for whoever asked.
    const slash = computed(() => draft.value.trimStart().startsWith(`/`));
    const invite = computed(() => (own.value && askMessage.value === undefined ? host.dock.shown.value?.reply : undefined));
    return {
        askMessage,
        replies: computed(() => own.value && !slash.value && (askMessage.value !== undefined || invite.value !== undefined)),
        along: computed(() => (slash.value ? undefined : host.dock.lines.value.find((entry) => entry.along !== undefined)?.along)),
        invite,
    };
};
