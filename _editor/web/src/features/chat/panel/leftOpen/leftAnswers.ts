import { sandboxValue } from "@intentic/extension-api";
import { leftOpenAnswerIsErrand } from "@intentic/sandbox-contract/schemas/agents";
import type { LeftOpenItem, LeftOpenPick } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";
import { reactive } from "vue";
import { clearQuestionDraft, readQuestionDraft, writeQuestionDraft } from "../../drafts/questionDraft";

// ANSWERS TO WHAT A CLOSING ASKED AND OFFERED, given where it is read (ChatLeftOpen) and sent as one message that sets each
// beside its question, as the reader would have typed it: of 29 replies to such closings here most were "1. Yes. 2. Do it
// yourself.", counted off against a reply that had scrolled away. Kept outside the line that takes them, and in the
// browser for a reload, as a question card's are, so a pane closed half-way through loses nothing.

/** What one press answers: `decide` and `doIt` hand a question or an errand back to the agent; `do` is for work it offers; `skip`, not needed, is said of anything. */
export type LeftPick = LeftOpenPick;

export interface LeftAnswer {
    readonly pick: LeftPick | undefined;
    readonly words: string;
}

const NONE: LeftAnswer = { pick: undefined, words: `` };

const PICKS = {
    "yes-no": [`yes`, `no`, `decide`, `skip`],
    open: [`decide`, `skip`],
    errand: [`done`, `doIt`, `skip`],
    offer: [`do`, `skip`],
} as const satisfies Record<NonNullable<LeftOpenItem["asks"]> | `errand` | `offer`, readonly LeftPick[]>;
export type LeftKind = keyof typeof PICKS;

/** What an item wants of the reader: an answer, a step only they can take, or nothing (work the agent left or offers). */
export const leftKind = ({ kind, asks, text }: LeftOpenItem): LeftKind => {
    if (kind !== `owner`) {
        return `offer`;
    }
    // An older read filed "answer the approval card" as an open question; it is an action, with an action's answers.
    if (asks === `open` && leftOpenAnswerIsErrand(text)) {
        return `errand`;
    }
    // compat(daemon<1.474.0): such a sandbox says only that an item is the reader's, not that it is a question.
    return asks ?? (text.trimEnd().endsWith(`?`) ? `open` : `errand`);
};
export const isOffer = (item: LeftOpenItem): boolean => leftKind(item) === `offer`;

/** The answers one press gives, in the order they are offered, the likeliest first. */
export const picksOf = (item: LeftOpenItem): readonly LeftPick[] => PICKS[leftKind(item)];

const WORDS = {
    yes: () => t(`chat.chatLeftOpen.yes`),
    no: () => t(`chat.chatLeftOpen.no`),
    decide: () => t(`chat.chatLeftOpen.youDecide`),
    done: () => t(`chat.chatLeftOpen.done`),
    doIt: () => t(`chat.chatLeftOpen.youDoIt`),
    do: () => t(`chat.chatLeftOpen.doIt`),
    skip: () => t(`chat.chatLeftOpen.skip`),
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

/** An item and the answer it stands at. */
export interface GivenAnswer {
    readonly item: LeftOpenItem;
    readonly answer: LeftAnswer;
}

/** Not needed, which one press says of any item. */
export const skipOf = (item: LeftOpenItem): GivenAnswer => ({ item, answer: { pick: `skip`, words: `` } });

/** Turned down: it comes off the record on the press, and by itself is nothing to send a message about. */
export const isSkipped = ({ answer }: GivenAnswer): boolean => answer.pick === `skip`;

// Both may be given: "Yes. Keep the export though."
const said = ({ pick, words }: LeftAnswer): string => [pick === undefined ? `` : `${pickWord(pick)}.`, words.trim()].filter((part) => part !== ``).join(` `);
const asked = ({ item, answer }: GivenAnswer): string => `${item.text}\n→ ${isAnswered(answer) ? said(answer) : t(`chat.chatLeftOpen.noAnswerYet`)}`;

const listed = (given: readonly GivenAnswer[]): string => given.map(({ item, answer }) => [`- ${item.text}`, answer.words.trim()].filter((part) => part !== ``).join(` → `)).join(`\n`);

/**
 * The message: each question with its answer under it, one still unanswered said to be, so the agent can ask again; then
 * the offers to take up and the ones not to. An offer left alone is not named, and stays on the record. Undefined where
 * there is nothing to tell the agent: no answer at all, or only offers turned down.
 */
export const answersMessage = (given: readonly GivenAnswer[]): string | undefined => {
    const answered = given.filter(({ answer }) => isAnswered(answer));
    if (answered.every(isSkipped)) {
        return undefined;
    }
    const offers = answered.filter(({ item }) => isOffer(item));
    const [wanted, dropped] = [offers.filter((offer) => !isSkipped(offer)), offers.filter(isSkipped)];
    return [
        ...given.filter(({ item }) => !isOffer(item)).map(asked),
        ...(wanted.length === 0 ? [] : [t(`chat.chatLeftOpen.doWith`, { items: listed(wanted) })]),
        ...(dropped.length === 0 ? [] : [t(`chat.chatLeftOpen.leaveOut`, { items: listed(dropped) })]),
    ].join(`\n\n`);
};
