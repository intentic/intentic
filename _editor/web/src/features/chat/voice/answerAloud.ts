import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { shallowRef } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { openQuestion, picksOn } from "../drafts/questionAnswer";
import { OTHER_LABEL } from "../drafts/questionDraft";
import { cardWords } from "./cardWords";
import { type AnswerPart, type SpokenCard, spokenCardOf } from "./voiceCards";

// The card a conversation waits on, put aloud and answered aloud. One of several questions' answers goes where a hand's pick
// goes: the card's own draft (drafts/questionAnswer.ts), so what is said is ticked on screen as it is said, either way of
// answering can finish what the other began, and the last one sends the card whole.

type Asked = Pick<Conversation, `conversationId` | `box` | `requests`> & { readonly transcript: Pick<Conversation[`transcript`], `messages`> };

/** The last question a spoken answer went to, so whoever asks them aloud goes on to the next. */
export const saidLast = shallowRef<{ readonly requestId: string; readonly step: number }>();

/** The card waiting in `conversation` as it is put to the person now, or undefined; one whose answer is on its way asks for no other. */
export const cardAloud = ({ transcript, box, requests }: Asked): SpokenCard | undefined => {
    const card = spokenCardOf(transcript.messages.value, cardWords(), (requestId) => picksOn(requestId, box.value));
    return card === undefined || requests.isReplying(card.requestId) ? undefined : card;
};

const questionsOf = ({ transcript }: Asked, requestId: string): readonly AskQuestion[] =>
    transcript.messages.value.findLast((message) => message.question?.requestId === requestId)?.question?.questions ?? [];

/** Keeps the draft of a card of several questions while it is asked aloud, drawn on this page or not; returns the way to let go. */
const holdDraft = (conversation: Asked, card: SpokenCard): (() => void) => {
    const questions = card.kind === `question` ? questionsOf(conversation, card.requestId) : [];
    if (questions.length < 2) {
        return () => {};
    }
    const held = openQuestion(card.requestId, questions, conversation.box.value, useSandbox().activeSandboxId.value);
    return () => {
        held.readers.value -= 1;
    };
};

const keep = (conversation: Asked, card: SpokenCard, { index, labels, words }: AnswerPart): void => {
    const held = openQuestion(card.requestId, questionsOf(conversation, card.requestId), conversation.box.value, useSandbox().activeSandboxId.value);
    held.selections.value = { ...held.selections.value, [index]: words === undefined ? [...labels] : [...labels, OTHER_LABEL] };
    if (words !== undefined) {
        held.otherTexts.value = { ...held.otherTexts.value, [index]: words };
    }
    held.readers.value -= 1;
};

/**
 * Takes words said back as the answer to the card waiting in `conversation`: its whole answer, sent (`whole`), or one of its
 * questions', the rest still to be asked (`part`). Undefined where no card waits, or it cannot read them.
 */
export const answerAloud = (conversation: Asked, heard: string): `whole` | `part` | undefined => {
    const card = cardAloud(conversation);
    const answer = card?.answer(heard);
    if (card === undefined || answer === undefined) {
        return undefined;
    }
    saidLast.value = { requestId: card.requestId, step: card.step };
    if (answer.part !== undefined) {
        keep(conversation, card, answer.part);
        return `part`;
    }
    void conversation.requests.reply(card.requestId, answer.whole);
    return `whole`;
};

/** What useVoiceTalk needs of the cards of one conversation. */
export interface CardsAloud {
    readonly card: () => SpokenCard | undefined;
    readonly answer: (heard: string) => `whole` | `part` | undefined;
    readonly hold: (card: SpokenCard) => () => void;
}

export const cardsAloud = (conversation: () => Asked): CardsAloud => ({
    card: () => cardAloud(conversation()),
    answer: (heard) => answerAloud(conversation(), heard),
    hold: (card) => holdDraft(conversation(), card),
});
