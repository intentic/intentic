import { t } from "@intentic/ui/i18n";
import type { CardWords } from "./voiceCards";

/** The words a card is said with, in the reader's language now. */
export const cardWords = (): CardWords => ({
    question: (question, options) => t(`chat.voiceCards.question`, { question, options }),
    questions: (count, first) => t(`chat.voiceCards.questions`, { count, first }, count),
    permission: (action) => t(`chat.voiceCards.permission`, { action }),
    plan: (title) => t(`chat.voiceCards.plan`, { title }),
    or: t(`chat.voiceCards.or`),
});
