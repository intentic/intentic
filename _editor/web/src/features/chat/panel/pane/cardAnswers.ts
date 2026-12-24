import type { Ref } from "vue";
import { composerAnswer, planFeedback } from "../../../../models/conversations/session/cardReplies";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import type { SendHost } from "./composerSend";

// The composer's answers to the card a turn waits on: a plan's two (approve with notes, keep planning), and a question's
// or a page's one, the words in the box.

// Whether a press may go at all: the sandbox answers, and the reader may drive this chat.
export const pressable = (host: Pick<SendHost, "reachable" | "canDrive">): boolean => host.reachable.value && host.canDrive.value;

type AnswerHost = Pick<SendHost, "view" | "staging" | "editorContext" | "history" | "pin">;

// Empties the box into the card's answer. Awaited: an answer the daemon did not take puts the words and files back, ahead
// of what was typed while it was out, and the card stays answerable (its error line says why).
const replyWithWords = async (
    { view, editorContext, history, pin }: AnswerHost,
    requestId: string,
    reply: Parameters<Conversation["requests"]["reply"]>[1],
    settle: () => void,
): Promise<void> => {
    const { draft, attachments } = view;
    const text = draft.value.trim();
    const staging = attachments.value;
    attachments.value = [];
    editorContext.include.value = false;
    settle();
    if (!(await view.conversation.value.requests.reply(requestId, reply))) {
        draft.value = [text, draft.value].filter((words) => words !== ``).join(`\n`);
        attachments.value = [...staging, ...attachments.value];
        return;
    }
    if (text.length > 0) {
        history.value?.record(text);
    }
    pin();
};

// Approval carries the composer's notes into execution. Restore the notes if the decision was refused.
// Keep planning sends the same notes as revision feedback.
export const planAnswers = (
    host: SendHost,
    planMessage: Readonly<Ref<ChatMessage | undefined>>,
    composer: { readonly settle: () => void; readonly sendDraft: () => void },
) => {
    const { view } = host;
    const { draft, staged } = view;
    const approvePlan = async (): Promise<void> => {
        const plan = planMessage.value?.plan;
        if (plan === undefined || !pressable(host)) {
            return;
        }
        const text = draft.value.trim();
        const files = host.staging.snapshot();
        if (text.length === 0 && files.length === 0) {
            await view.conversation.value.requests.reply(plan.requestId, { kind: `plan`, approve: true, feedback: undefined });
            return;
        }
        await replyWithWords(host, plan.requestId, { kind: `plan`, approve: true, feedback: planFeedback(text, files) }, composer.settle);
    };
    const keepPlanning = (): void => {
        const plan = planMessage.value?.plan;
        if (plan === undefined || !pressable(host)) {
            return;
        }
        if (staged.value) {
            composer.sendDraft();
            return;
        }
        void view.conversation.value.requests.reply(plan.requestId, { kind: `plan`, approve: false });
    };
    return { approvePlan, keepPlanning };
};

// The composer's words as the answer to the question or page waiting above, in the reader's own words: the turn goes on
// with them at once. They used to wait behind the card as a message "for after" (2026-11-03), so a reader whose answer
// was none of the options had to pick one to be heard, and wrote what they meant into a note beside the pick.
export const useAskAnswer = (
    host: AnswerHost,
    askMessage: Readonly<Ref<ChatMessage | undefined>>,
    settle: () => void,
) => {
    const { draft } = host.view;
    const answer = async (): Promise<void> => {
        const message = askMessage.value;
        const requestId = message?.question?.requestId ?? message?.pageAsk?.requestId;
        const text = draft.value.trim();
        const reply = composerAnswer(message, text, host.staging.snapshot());
        if (requestId === undefined || reply === undefined) {
            return;
        }
        await replyWithWords(host, requestId, reply, settle);
    };
    return { answer };
};
