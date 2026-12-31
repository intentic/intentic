import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef } from "vue";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { AskDock } from "../asks/askDock";
import { type Dock, type DockAlong, type DockBox, useDock } from "../../dock/dockSeats";

// THE MESSAGE BOX IS WHERE A QUESTION OVER IT IS ANSWERED IN THE READER'S OWN WORDS, so no line of the dock needs a field.
// ONE SEND, AND NOTHING TO CHOOSE: whatever is in the box goes at the press as the reader's reply to the agent that asked,
// and which question it answers, or whether it says something else besides, is the agent's to read.
//
// | The question over the box                      | What the words in the box do                                          |
// | ---------------------------------------------- | --------------------------------------------------------------------- |
// | A card the turn waits on (`askMessage`)        | Answer it, and the turn goes on                                       |
// | One the last reply asked (the dock's `reply`)  | Go as the next message, with what was answered on the line (`along`)  |
//
// A PRESS ON THE LINE THAT SENDS TAKES THE BOX WITH IT (2026-12-30), the same message the other way round: "Yes" pressed over
// "but keep the old logo" is one reply, whichever of the two was given last. For two days such a press sent the answer alone
// and left the words (and `sentFrom` then lost them), so what the reader meant to add never reached the agent. A press that
// sends nothing (one of several answers, Skip) leaves the box as it is, and so does any press while the box is for something
// else: a command, an armed edit, the agent's voice, a run, words with a time of their own.
//
// Only what is on screen counts, never when the words were begun. For a day (2026-12-27) words begun under a question were
// its answer and older ones a message, which nothing on screen said; then both presses stood at the box's end, Answer and
// Send, and the owner turned that down (2026-12-28): it asked at every message what people answer and add to in one breath.
// With a payment or the land line up instead, words are an ordinary message, and where no line is drawn (the scratch pad's
// one-line bar) they go to the card the turn is parked on. What answers the reader's own press (a command's readout, a
// message that came back) is laid over the question and changes nothing of this (`Dock.addressed`).

export interface DockAnswer {
    /** The card the words in the box answer, a question or a page: the one that is up, or with no line drawn the one waiting. */
    readonly askMessage: ComputedRef<ChatMessage | undefined>;
    /** A question stands over the box, so what is sent is the reply to it: the send button says so. */
    readonly replies: ComputedRef<boolean>;
    /** What is in the box goes with a press on a line that sends (DockBox). */
    readonly rides: ComputedRef<boolean>;
    /** What the next message takes with it from the line of what the last reply asked. */
    readonly along: ComputedRef<DockAlong | undefined>;
    /** What an empty box says under such a line. */
    readonly invite: ComputedRef<string | undefined>;
}

export interface DockAnswerHost {
    readonly view: Pick<ConversationView, "conversation" | "draft" | "staged" | "connected" | "editing" | "ending" | "pendingAskMessage">;
    readonly dock: Pick<Dock, "lines" | "addressed">;
    readonly asks: Pick<AskDock, "selected">;
    /** Whether something else has the box: the agent's voice, a workflow or a loop the next message goes through, a bar in its place. */
    readonly taken: () => boolean;
}

const upMessage = ({ view, dock, asks }: DockAnswerHost): ChatMessage | undefined => {
    const waiting = view.ending.value === undefined ? view.pendingAskMessage.value : undefined;
    const up = dock.addressed.value;
    if (waiting === undefined || up === undefined) {
        return waiting;
    }
    const ask = up.seat === `ask` ? asks.selected.value : undefined;
    return ask?.source === `card` && (ask.field === `question` || ask.field === `pageAsk`) ? ask.message : undefined;
};

export const useDockAnswer = (host: DockAnswerHost): DockAnswer => {
    const { conversation, draft, staged, connected, editing } = host.view;
    const askMessage = computed(() => upMessage(host));
    const own = computed(() => connected.value && editing.value === undefined && !host.taken());
    // A slash command is for the chat, not for whoever asked.
    const slash = computed(() => draft.value.trimStart().startsWith(`/`));
    const invite = computed(() => (own.value && askMessage.value === undefined ? host.dock.addressed.value?.reply : undefined));
    return {
        askMessage,
        replies: computed(() => own.value && !slash.value && (askMessage.value !== undefined || invite.value !== undefined)),
        rides: computed(() => own.value && !slash.value && staged.value && conversation.value.sendLater.value === undefined),
        along: computed(() => (slash.value ? undefined : host.dock.lines.value.find((entry) => entry.along !== undefined)?.along)),
        invite,
    };
};

/** The box as a press over it takes it along: by the composer's own send, with what refuses that (composerSend.ts). */
export const dockBoxOf = (
    { rides }: Pick<DockAnswer, "rides">,
    send: { readonly refusal: ComputedRef<string | undefined>; readonly submit: () => void; readonly answerWith: DockBox["answer"] },
): DockBox => ({
    rides,
    stuck: computed(() => rides.value && send.refusal.value !== undefined),
    send: () => send.submit(),
    answer: send.answerWith,
});

/** What a press that answers a card says of the box it takes along, and whether it has to wait for it (DockBox). */
export const useBoxBeside = () => {
    const t = useT();
    const dock = useDock();
    return {
        hint: computed(() => (dock?.box.value?.rides.value === true ? t(`chat.dock.withBox`) : undefined)),
        stuck: computed(() => dock?.box.value?.stuck.value === true),
    };
};
