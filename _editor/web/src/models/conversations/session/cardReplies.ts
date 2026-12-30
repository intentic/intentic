import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { RequestField, TranscriptRequests } from "@intentic/sandbox-contract/events/transcript";
import { settledRequests } from "@intentic/sandbox-contract/policy/request-status";
import { isNeedId } from "@intentic/sandbox-contract/schemas/needs";
import { t } from "@intentic/ui/i18n";
import { ref } from "vue";
import { type AnsweredPark, cardAnswered } from "./cardAnswered";
import { sendReply } from "../../../client/sandbox/streams/turnStream";
import { awayAt, whenAnswering } from "../../../client/sandbox/wake/sandboxAway";
import { accessReasonOf } from "../../../client/sandbox/access/accessReason";
import { accessWords } from "../../../client/sandbox/access/accessWords";
import type { ChatAttachment, ChatMessage } from "../transcript/transcript";
import type { Conversation } from "./conversation";
import type { TranscriptView } from "./transcriptView";
import type { TurnClient } from "./turnClient";

// The one way a turn parked on a card is answered, whatever the card: a plan, a question, a permission prompt, the
// browser and terminal help asks, the capability, payment, card and credential offers. The daemon un-parks the turn first and
// the card freezes only once that landed, by the same rule the daemon's own `resolved` row uses (settledRequests).

type WithoutRequest<R> = R extends unknown ? Omit<R, "requestId"> : never;

// A card's answer as the contract types it, less the request id `reply` is addressed by.
export type CardAnswer = WithoutRequest<AgentReply>;
type QuestionReply = Extract<CardAnswer, { kind: "question" }>;

/** What was picked on a question card, as its answer says it: each question's picks, and the files given with one. */
export type QuestionPicks = Pick<QuestionReply, "answers" | "attachments">;

// The board's flag each kind of answer clears (AgentAttention), where the card has one; a payment or a hand-off has none.
const parkOf = (kind: CardAnswer["kind"]): AnsweredPark | undefined => {
    switch (kind) {
        case `plan`:
        case `question`:
        case `permission`:
            return kind;
        // The board reads a page waiting on an answer as a question for you.
        case `page_ask`:
            return `question`;
        case `capability_offer`:
            return `capability`;
        case `credential_offer`:
            return `credential`;
        default:
            return undefined;
    }
};

// Which transcript field holds the card each kind of answer settles.
const FIELD_OF: Readonly<Record<CardAnswer["kind"], RequestField>> = {
    plan: `plan`,
    question: `question`,
    permission: `permission`,
    browser_help: `browserHelp`,
    terminal_help: `terminalHelp`,
    capability_offer: `capabilityOffer`,
    payment_offer: `paymentOffer`,
    card_offer: `cardOffer`,
    credential_offer: `credentialOffer`,
    page_ask: `pageAsk`,
};

// What the error line says when the daemon didn't take an answer, in the words each card has always used.
const refusalOf = (answer: CardAnswer): string => {
    switch (answer.kind) {
        case `plan`:
            return t(`chat.cardReplies.planNotRecorded`);
        case `question`:
        case `page_ask`:
            return answer.cancelled === true ? t(`chat.cardReplies.questionNotDismissed`) : t(`chat.cardReplies.answersNotSubmitted`);
        case `permission`:
            return t(`chat.cardReplies.decisionTurnEnded`);
        case `payment_offer`:
        case `card_offer`:
            return t(`chat.cardReplies.decisionOfferExpired`);
        // The one card whose answer can be refused on who is pressing: enforced server-side against the verified identity.
        case `credential_offer`:
            return t(`chat.cardReplies.decisionNotYours`);
        case `capability_offer`:
            return t(`chat.cardReplies.decisionAskExpired`);
        case `browser_help`:
        case `terminal_help`:
            return t(`chat.cardReplies.sendTurnEnded`);
    }
};

// What a landed answer does to the turn: a dismissed question ends it (both lines, "Question dismissed." and
// "Stopped.", are the daemon's own); a denial with nothing to steer by stops it; anything else lets it go on, and the
// daemon says into it whatever waited behind the card, for every window at once.
const afterReply = (answer: CardAnswer): "end" | "stop" | "go on" => {
    if (answer.kind === `question` && answer.cancelled === true) {
        return `end`;
    }
    if (answer.kind === `permission` && answer.decision === `deny` && answer.feedback === undefined) {
        return `stop`;
    }
    return `go on`;
};

// The permission card's answer between allowing a call and stopping the turn: this one call refused, the turn left to go
// on, which a denial with words to steer by does. The daemon hands those words to the model as the reason the call was
// refused, so they are addressed to the agent.
export const SKIP_CALL: Extract<CardAnswer, { kind: "permission" }> = {
    kind: `permission`,
    decision: `deny`,
    feedback: `The user declined this one call but wants you to keep going.`,
};

// A plan's rejection feedback: what was typed, and the staged files as `@`-prefixed workspace paths, the one text field
// the wire reply has; undefined when there is neither.
export const planFeedback = (text: string | undefined, attachments: readonly ChatAttachment[] = []): string | undefined => {
    const written = [text?.trim(), ...attachments.map((file) => `@${file.path}`)].filter(Boolean).join(`\n`);
    return written.length > 0 ? written : undefined;
};

// What an own-words answer with files and no words says, so the answer is never blank (the question card's Other row too).
export const FILES_ONLY_ANSWER = `(see the attached file)`;

// The words answer every ask nothing was picked for, whole, since they are one reply to the card rather than to any one of
// them; where each has its pick they stand beside the last one's. The files go with the first ask that takes the words.
const questionReply = (questions: readonly AskQuestion[], words: string, files: readonly ChatAttachment[], picked: QuestionPicks): QuestionReply => {
    const picksOf = ({ question }: AskQuestion): readonly string[] => picked.answers?.[question] ?? [];
    const unpicked = questions.filter((ask) => picksOf(ask).length === 0);
    const takers = unpicked.length > 0 ? unpicked : questions.slice(-1);
    const said = words.length > 0 ? [words] : unpicked.length > 0 ? [FILES_ONLY_ANSWER] : [];
    const answer: QuestionReply = {
        kind: `question`,
        answers: Object.fromEntries(questions.map((ask) => [ask.question, [...picksOf(ask), ...(takers.includes(ask) ? said : [])]])),
    };
    const attachments = { ...picked.attachments };
    const first = takers[0]?.question;
    if (first !== undefined && files.length > 0) {
        attachments[first] = [...(attachments[first] ?? []), ...files.map((file) => file.path)];
    }
    if (Object.keys(attachments).length > 0) {
        answer.attachments = attachments;
    }
    return answer;
};

/**
 * The composer's words as the answer to the question or page card `message` holds, in the reader's own words, the way
 * the card's own Other row answers (2026-11-03: words typed while a card waited were held until a pick, so a reader who
 * meant "neither" had to pick one), with what was `picked` on a question's card (questionReply); the daemon says an answer
 * every ask shares once (question-answers.ts). A page takes them as a JSON string, its answer's one form, the files named
 * in it as a plan's notes name them. Undefined with nothing to say, or no such card waiting.
 */
export const composerAnswer = (
    message: ChatMessage | undefined,
    text: string,
    attachments: readonly ChatAttachment[] = [],
    picked: QuestionPicks = {},
): CardAnswer | undefined => {
    const words = text.trim();
    if (words.length === 0 && attachments.length === 0) {
        return undefined;
    }
    const question = message?.question;
    if (question?.status === `pending`) {
        return questionReply(question.questions, words, attachments, picked);
    }
    if (message?.pageAsk?.status === `pending`) {
        return { kind: `page_ask`, value: JSON.stringify(planFeedback(words, attachments)) };
    }
    return undefined;
};

// The request id of the card a row holds; a row holds at most one.
export const requestIdOf = (row: TranscriptRequests): string | undefined =>
    Object.values(FIELD_OF)
        .map((field) => row[field]?.requestId)
        .find((requestId) => requestId !== undefined);

// What replying reads and writes of the conversation around it.
type RepliesHost = Pick<Conversation, "conversationId" | "box" | "error" | "peek"> & {
    readonly transcript: Pick<TranscriptView, "messages" | "attachCard">;
    readonly turn: Pick<TurnClient, "stop" | "endedByReader">;
};

export class CardReplies {
    // Cards whose answer is in flight, by request id; claimed before the request leaves so it can't double-answer.
    private readonly replying = ref<ReadonlySet<string>>(new Set());

    constructor(private readonly host: RepliesHost) {}

    /** Whether this card's answer is on its way, for the view that must stop offering the other answers. */
    isReplying(requestId: string): boolean {
        return this.replying.value.has(requestId);
    }

    // Answers the still-pending card `requestId` names; false when there is none to answer, a second press is already
    // on its way, or the daemon didn't take it (said on the error line, and the card stays answerable). A sandbox that is
    // away is waited for, the answer on its way until then, rather than failed at: the turn is parked there all the while.
    async reply(requestId: string, answer: CardAnswer): Promise<boolean> {
        const field = FIELD_OF[answer.kind];
        const rows = this.host.transcript.messages.value.filter((row) => row[field]?.requestId === requestId);
        // More than one where a later turn met a gate's ask still open and drew it again.
        const holding = rows.filter((row) => row[field]?.status === `pending`);
        // A gate's ask from before the rows this window read, drawn from its need (pendingAsks.ts): no turn here holds on it.
        const unloaded = rows.length === 0 && isNeedId(requestId);
        if ((holding.length === 0 && !unloaded) || this.replying.value.has(requestId)) {
            return false;
        }
        this.host.peek.value = false;
        this.replying.value = new Set(this.replying.value).add(requestId);
        try {
            const body = { ...answer, requestId } as AgentReply;
            if (awayAt(this.host.box.value)) {
                await whenAnswering(() => this.host.box.value);
            }
            const failed = await sendReply(this.host.box.value, body);
            if (failed !== undefined) {
                // Refused on the reader's access (a viewer, agents off): said as that, never as an expired card or one
                // that "may not be yours".
                const reason = accessReasonOf(failed);
                this.host.error.value = reason === undefined ? refusalOf(answer) : accessWords(reason).note;
                return false;
            }
            // The same derivation the daemon uses for the `resolved` row, applied here so the card reads answered; only
            // this card, since the rule reads every other one it is handed as left unanswered.
            for (const message of holding) {
                this.host.transcript.attachCard(message.id, settledRequests(cardOf(message, field), body));
            }
            // The board and the rail stop saying it waits on you now, not a roster frame later.
            cardAnswered(this.host.conversationId, parkOf(answer.kind));
        } finally {
            // Released even on failure: the card goes back to `pending` on screen, so it must be answerable again.
            const left = new Set(this.replying.value);
            left.delete(requestId);
            this.replying.value = left;
        }
        const next = unloaded ? `go on` : afterReply(answer);
        if (next === `end`) {
            this.host.turn.endedByReader(`dismiss`);
        } else if (next === `stop`) {
            this.host.turn.stop();
        }
        return true;
    }
}

// One card of a row, alone, in the shape the settling rule reads.
const cardOf = (message: ChatMessage, field: RequestField): TranscriptRequests => ({ [field]: message[field] });
