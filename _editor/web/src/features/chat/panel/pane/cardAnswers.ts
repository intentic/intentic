import { computed, type Ref } from "vue";
import { type CardAnswer, composerAnswer, type QuestionPicks } from "../../../../models/conversations/session/cardReplies";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { SendHost } from "./composerSend";
import { picksOn } from "../../drafts/questionAnswer";
import { stagedFiles } from "../../drafts/useChatAttachments";

// The composer's answers to the card a turn waits on: a plan's two (approve with notes, keep planning), and a question's
// or a page's one, the words in the box.

type AnswerHost = Pick<SendHost, "view" | "editorContext" | "history" | "pin">;

// Empties the box of `chat` into its card's answer. Awaited: an answer the daemon did not take puts the words and files
// back, ahead of what was typed while it was out, and the card stays answerable (its error line says why). Whether it took it.
export const replyWithWords = async (
    { view, editorContext, history, pin }: AnswerHost,
    chat: Conversation,
    requestId: string,
    reply: CardAnswer,
    settle: () => void,
): Promise<boolean> => {
    const { draft, attachments } = chat;
    const shown = (): boolean => view.conversation.value === chat;
    const text = draft.value.trim();
    const staging = attachments.value;
    attachments.value = [];
    if (shown()) {
        editorContext.include.value = false;
    }
    settle();
    if (!(await chat.requests.reply(requestId, reply))) {
        draft.value = [text, draft.value].filter((words) => words !== ``).join(`\n`);
        attachments.value = [...staging, ...attachments.value];
        return false;
    }
    if (text.length > 0) {
        history.value?.record(text);
    }
    if (shown()) {
        pin();
    }
    return true;
};

// How a press that needs the sandbox is carried out, and how the box is emptied after it (composerSpend.ts).
interface Spending {
    readonly whenThere: (chat: Conversation, needs: boolean, go: (held: boolean) => void) => void;
    readonly settle: (chat: Conversation, held: boolean) => void;
}

// Approval carries the composer's notes into execution. Restore the notes if the decision was refused.
// Keep planning sends the same notes as revision feedback. A decision with no notes waits for the sandbox on the card itself
// (CardReplies.reply); one with notes keeps them in the box until it can go.
export const planAnswers = (
    { view, canDrive }: Pick<SendHost, "view" | "canDrive">,
    planMessage: Readonly<Ref<ChatMessage | undefined>>,
    withNotes: (planId: string, approve: boolean) => void,
) => {
    const approvePlan = async (): Promise<void> => {
        const plan = planMessage.value?.plan;
        if (plan === undefined || !canDrive.value) {
            return;
        }
        if (view.staged.value) {
            withNotes(plan.requestId, true);
            return;
        }
        await view.conversation.value.requests.reply(plan.requestId, { kind: `plan`, approve: true, feedback: undefined });
    };
    const keepPlanning = (): void => {
        const plan = planMessage.value?.plan;
        if (plan === undefined || !canDrive.value) {
            return;
        }
        if (view.staged.value) {
            withNotes(plan.requestId, false);
            return;
        }
        void view.conversation.value.requests.reply(plan.requestId, { kind: `plan`, approve: false });
    };
    return { approvePlan, keepPlanning };
};

// The composer's words as the answer to the question or page waiting above, in the reader's own words: the turn goes on
// with them at once. They used to wait behind the card as a message "for after" (2026-11-03), so a reader whose answer
// was none of the options had to pick one to be heard, and wrote what they meant into a note beside the pick.
//
// A PICK AND WORDS ARE ONE ANSWER, WHICHEVER PRESS SENDS IT (2026-12-30): an option pressed over words in the box left them
// behind, and words sent under a card with something picked on it dropped the pick.
export const useAskAnswer = (host: AnswerHost, askMessage: Readonly<Ref<ChatMessage | undefined>>, { whenThere, settle }: Spending) => {
    const requestOf = (message: ChatMessage | undefined): string | undefined => message?.question?.requestId ?? message?.pageAsk?.requestId;
    /** The box to the card `requestId`, beside what was picked there; whether the card took it now, rather than waiting for the sandbox (heldPress.ts). */
    const answerWith = (requestId: string, picked: QuestionPicks): Promise<boolean> => {
        const chat = host.view.conversation.value;
        return new Promise((took) => {
            whenThere(chat, true, (held) => {
                // Read as it goes, maybe after a wait: answered elsewhere meanwhile, the card takes nothing and the words stay in the box.
                const message = chat.transcript.messages.value.findLast((row) => requestOf(row) === requestId);
                const reply = composerAnswer(message, chat.draft.value.trim(), stagedFiles(chat.attachments.value), picked);
                took(reply === undefined ? false : replyWithWords(host, chat, requestId, reply, () => settle(chat, held)));
            });
            if (chat.held.standing.value) {
                took(false);
            }
        });
    };
    const picked = (requestId: string): QuestionPicks => picksOn(requestId, host.view.conversation.value.box.value);
    const answer = (): void => {
        const requestId = requestOf(askMessage.value);
        if (requestId !== undefined) {
            void answerWith(requestId, picked(requestId));
        }
    };
    /** Whether something is picked on the card already, which the box's own send takes along. */
    const hasPicks = computed(() => {
        const requestId = requestOf(askMessage.value);
        return requestId !== undefined && Object.values(picked(requestId).answers ?? {}).some((picks) => picks.length > 0);
    });
    return { answer, answerWith, hasPicks };
};
