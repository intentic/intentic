import { t } from "@intentic/ui/i18n";
import { errandOf } from "../../../../models/conversations/run/errands";
import { type ChatMessage, continuationKind } from "../../../../models/conversations/transcript/transcript";

// What a prompt and the line under it say to a reader, wherever its turn is drawn.

/** A prompt as the reader sees it: the app's own "Continue" (sent in English, the words the agent reads) in the reader's
 *  language, anything the user typed as typed. */
export const promptWords = (message: ChatMessage): string => {
    const kind = message.role === `user` ? continuationKind(message.text) : undefined;
    if (kind === `plain`) {
        return t(`ui.action.continue`);
    }
    return kind === `afterDenial` ? t(`chat.chatMessageView.continueWithoutDeclined`) : message.text;
};

const foldedLabel = (message: ChatMessage): string => errandOf(message)?.label ?? promptWords(message).trim();

/** Trailer naming the latest thing that kept a turn going, of the messages folded into it, and how many said the same. */
export const trailerOf = (folded: readonly ChatMessage[] = []): string | undefined => {
    const last = folded.at(-1);
    if (last === undefined) {
        return undefined;
    }
    const label = foldedLabel(last);
    const count = folded.filter((message) => foldedLabel(message) === label).length;
    return count > 1 ? `↳ ${label} ×${count}` : `↳ ${label}`;
};
