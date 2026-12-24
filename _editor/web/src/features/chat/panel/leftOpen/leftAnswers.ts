import { sandboxValue } from "@intentic/extension-api";
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { reactive } from "vue";
import { clearQuestionDraft, readQuestionDraft, writeQuestionDraft } from "../../drafts/questionDraft";

// ANSWERS TO WHAT A CLOSING ASKED, given where it is read (ChatLeftAsks) and sent as one message that sets each beside its
// question, as the reader would have typed it: of 29 replies to such closings here most were "1. Yes. 2. Do it yourself.",
// counted off against a reply that had scrolled away. Kept outside the line that takes them, and in the browser for a
// reload, as a question card's are, so a pane closed half-way through loses nothing.

/** What one press answers: `decide` and `doIt` hand it back to the agent. */
export type LeftPick = `yes` | `no` | `decide` | `done` | `doIt`;

export interface LeftAnswer {
    readonly pick: LeftPick | undefined;
    readonly words: string;
}

const NONE: LeftAnswer = { pick: undefined, words: `` };

const PICKS = {
    "yes-no": [`yes`, `no`, `decide`],
    open: [`decide`],
    errand: [`done`, `doIt`],
} as const satisfies Record<NonNullable<LeftOpenItem["asks"]> | `errand`, readonly LeftPick[]>;

// compat(daemon<1.474.0): such a sandbox says only that an item is the reader's, not that it is a question.
const kindOf = ({ asks, text }: LeftOpenItem): keyof typeof PICKS => asks ?? (text.trimEnd().endsWith(`?`) ? `open` : `errand`);

/** The answers one press gives, in the order they are offered, the likeliest first. */
export const picksOf = (item: LeftOpenItem): readonly LeftPick[] => PICKS[kindOf(item)];

const WORDS = {
    yes: () => t(`chat.chatLeftOpen.yes`),
    no: () => t(`chat.chatLeftOpen.no`),
    decide: () => t(`chat.chatLeftOpen.youDecide`),
    done: () => t(`chat.chatLeftOpen.done`),
    doIt: () => t(`chat.chatLeftOpen.youDoIt`),
} as const satisfies Record<LeftPick, () => string>;
export const pickWord = (pick: LeftPick): string => WORDS[pick]();

const answers = sandboxValue(() => reactive(new Map<string, LeftAnswer>()));
const keyOf = (conversationId: string, item: LeftOpenItem): string => `left-open/${conversationId}/${item.id}`;

export const leftAnswer = (conversationId: string, item: LeftOpenItem): LeftAnswer => {
    const key = keyOf(conversationId, item);
    const held = answers.value.get(key);
    if (held !== undefined) {
        return held;
    }
    const options = picksOf(item);
    const stored = readQuestionDraft(key, [{ multiSelect: false, options: options.map((label) => ({ label })) }]);
    return { pick: options.find((pick) => pick === stored.selections[0]?.[0]), words: stored.otherTexts[0] ?? `` };
};

export const isAnswered = ({ pick, words }: LeftAnswer): boolean => pick !== undefined || words.trim() !== ``;

export const setLeftAnswer = (conversationId: string, item: LeftOpenItem, answer: LeftAnswer): void => {
    const key = keyOf(conversationId, item);
    answers.value.set(key, answer);
    if (isAnswered(answer)) {
        writeQuestionDraft(key, { selections: answer.pick === undefined ? {} : { 0: [answer.pick] }, otherTexts: answer.words === `` ? {} : { 0: answer.words } });
    } else {
        clearQuestionDraft(key);
    }
};

/** Sent, or set aside: the next closing that asks the same starts with no answer. */
export const forgetLeftAnswers = (conversationId: string, items: readonly LeftOpenItem[]): void => {
    for (const item of items) {
        setLeftAnswer(conversationId, item, NONE);
    }
};

// Both may be given: "Yes. Keep the export though."
const said = ({ pick, words }: LeftAnswer): string => [pick === undefined ? `` : `${pickWord(pick)}.`, words.trim()].filter((part) => part !== ``).join(` `);

/** The message: each question with its answer under it, one still unanswered said to be, so the agent can ask again. */
export const answersMessage = (given: readonly { readonly item: LeftOpenItem; readonly answer: LeftAnswer }[]): string =>
    given.map(({ item, answer }) => `${item.text}\n→ ${isAnswered(answer) ? said(answer) : t(`chat.chatLeftOpen.noAnswerYet`)}`).join(`\n\n`);
