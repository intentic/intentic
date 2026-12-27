import type { PendingAsk } from "../../../../models/conversations/panel/pendingAsks";

// A QUESTION SHORT ENOUGH TO ANSWER ON ITS LINE: one question, one pick, a few options that are only their names. An option
// with a description or a mock-up is read before it is chosen, so its question opens as a card, where both are drawn.

const MOST_OPTIONS = 4;
// What fits beside the dock's icons in a side pane, over at most two rows of presses.
const MOST_LETTERS = 60;

export interface LineOptions {
    readonly question: string;
    readonly labels: readonly string[];
}

export const lineOptions = (ask: PendingAsk | undefined): LineOptions | undefined => {
    const card = ask?.source === `card` ? ask.message.question : undefined;
    const [question, ...more] = card?.questions ?? [];
    if (question === undefined || more.length > 0 || question.multiSelect || card?.document !== undefined) {
        return undefined;
    }
    const { options } = question;
    const bare = options.every(({ description, preview }) => description.trim() === `` && preview === undefined);
    const labels = options.map(({ label }) => label);
    return bare && labels.length > 0 && labels.length <= MOST_OPTIONS && labels.join(``).length <= MOST_LETTERS
        ? { question: question.question, labels }
        : undefined;
};
