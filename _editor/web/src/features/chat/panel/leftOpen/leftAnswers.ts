import { sandboxValue } from "@intentic/extension-api";
import { leftOpenAnswerIsErrand, leftOpenSettles } from "@intentic/sandbox-contract/schemas/agents";
import type { LeftOpenItem, LeftOpenPick } from "@intentic/sandbox-contract/schemas/agents";
import type { QuestionDraft } from "@intentic/sandbox-contract/schemas/composer-drafts";
import { t } from "@intentic/ui/i18n";
import { reactive } from "vue";
import { secretGiven } from "../../composer/answer/secretAnswer";
import { clearQuestionDraft, forgetQuestionFiles, questionFiles, readQuestionDraft, writeQuestionDraft } from "../../drafts/questionDraft";
import type { PendingAttachment } from "../../drafts/useChatAttachments";

// ANSWERS TO WHAT A CLOSING ASKED AND OFFERED, given where it is read (ChatLeftOpen) and sent as one message that sets each
// beside its question, as the reader would have typed it: of 29 replies to such closings here most were "1. Yes. 2. Do it
// yourself.", counted off against a reply that had scrolled away. Kept outside the line that takes them, and in the
// browser for a reload, as a question card's are, so a pane closed half-way through loses nothing.

/** What one press answers: `decide` and `doIt` hand a question or an errand back to the agent; `do` is for work it offers; `skip`, not needed, is said of anything. */
export type LeftPick = LeftOpenPick;

export interface LeftAnswer {
    readonly pick: LeftPick | undefined;
    readonly words: string;
    /** The value of a secret in place of words: held on this page alone, never in the browser's store, until it is sent. */
    readonly secret?: string | undefined;
    /** What was attached to it, uploads still going included. */
    readonly files?: readonly PendingAttachment[] | undefined;
}

const NONE: LeftAnswer = { pick: undefined, words: `` };

const PICKS = {
    "yes-no": [`yes`, `no`, `decide`, `skip`],
    open: [`decide`, `skip`],
    errand: [`done`, `doIt`, `skip`],
    offer: [`do`, `skip`],
    secret: [`skip`],
} as const satisfies Record<NonNullable<LeftOpenItem["asks"]> | `errand` | `offer` | `secret`, readonly LeftPick[]>;
export type LeftKind = keyof typeof PICKS;

/** What an item wants of the reader: an answer, a secret, a step only they can take, or nothing (work the agent left or offers). */
export const leftKind = ({ kind, asks, secret, text }: LeftOpenItem): LeftKind => {
    if (kind !== `owner`) {
        return `offer`;
    }
    if (secret === true) {
        return `secret`;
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

const storedAnswer = (key: string, item: LeftOpenItem) => readQuestionDraft(key, [{ multiSelect: false, options: picksOf(item).map((label) => ({ label })) }]);
// What a question that asks for a secret opens with: its field masked, nothing in it.
const unanswered = (item: LeftOpenItem): LeftAnswer => (leftKind(item) === `secret` ? { ...NONE, secret: `` } : NONE);

const givenTo = (key: string, item: LeftOpenItem): LeftAnswer => {
    const held = answers.value.get(key);
    if (held !== undefined) {
        return held;
    }
    const stored = storedAnswer(key, item);
    const pick = picksOf(item).find((one) => one === stored.selections[0]?.[0]);
    const words = stored.otherTexts[0] ?? ``;
    return words === `` ? { ...unanswered(item), pick } : { pick, words };
};
export const leftAnswer = (conversationId: string, item: LeftOpenItem): LeftAnswer => {
    const key = keyOf(conversationId, item);
    const files = questionFiles(key, 0).value;
    return files.length === 0 ? givenTo(key, item) : { ...givenTo(key, item), files };
};

export const isAnswered = ({ pick, words, secret, files = [] }: LeftAnswer): boolean =>
    pick !== undefined || words.trim() !== `` || secretGiven(secret) || files.length > 0;

// Everything but a secret's value, which a reload loses rather than the browser keeping it.
const store = (key: string, { pick, words }: LeftAnswer): void => {
    const files = questionFiles(key, 0).value.flatMap(({ name, path, status }) => (status === `done` ? [{ name, path }] : []));
    if (pick === undefined && words.trim() === `` && files.length === 0) {
        clearQuestionDraft(key);
        return;
    }
    const draft: QuestionDraft = { selections: pick === undefined ? {} : { 0: [pick] }, otherTexts: words === `` ? {} : { 0: words } };
    if (files.length > 0) {
        draft.otherFiles = { 0: files };
    }
    writeQuestionDraft(key, draft);
};
export const setLeftAnswer = (conversationId: string, item: LeftOpenItem, { pick, words, secret }: LeftAnswer): void => {
    const key = keyOf(conversationId, item);
    answers.value.set(key, { pick, words, secret });
    store(key, { pick, words });
};

/** What an item's files are held under (ChatAnswerField), those of before a reload back among them. */
export const leftFilesAt = (conversationId: string, item: LeftOpenItem): string => {
    const key = keyOf(conversationId, item);
    const files = questionFiles(key, 0);
    const landed = storedAnswer(key, item).otherFiles?.[0] ?? [];
    // Written only where there is something to bring back: a line asks this as it draws.
    if (files.value.length === 0 && landed.length > 0) {
        files.value = landed.map(({ name, path }) => ({ id: path, name, path, status: `done`, progress: 1 }));
    }
    return key;
};

/** Sent, or set aside: the next closing that asks the same starts with no answer. */
export const forgetLeftAnswers = (conversationId: string, items: readonly LeftOpenItem[]): void => {
    for (const item of items) {
        const key = keyOf(conversationId, item);
        // The stored one first: whatever reads the answer again as it goes would take it back from there.
        clearQuestionDraft(key);
        forgetQuestionFiles(key);
        answers.value.delete(key);
    }
};

/** An item and the answer it stands at. */
export interface GivenAnswer {
    readonly item: LeftOpenItem;
    readonly answer: LeftAnswer;
}

/** Not needed, which one press says of any item. */
export const skipOf = (item: LeftOpenItem): GivenAnswer => ({ item, answer: { pick: `skip`, words: `` } });

export const isSkipped = ({ answer }: GivenAnswer): boolean => answer.pick === `skip`;

/**
 * Answered with nothing for the agent to do about it: turned down, a step done that nothing follows from, a no to an offer. It comes
 * off the record on the press, and by itself is nothing to send a message about. What is written or attached beside it is.
 */
export const isSettled = ({ item, answer }: GivenAnswer): boolean => leftOpenSettles(item, answer) && (isSkipped({ item, answer }) || (answer.files ?? []).length === 0);

// What was given besides the press, a file by its name: which of several questions a picture answers is said nowhere else.
const inWords = ({ words, files = [] }: LeftAnswer): string =>
    [words.trim(), files.length === 0 ? `` : `(${files.map(({ name }) => name).join(`, `)})`].filter((part) => part !== ``).join(` `);
// Both may be given: "Yes. Keep the export though."
const said = (answer: LeftAnswer): string => [answer.pick === undefined ? `` : `${pickWord(answer.pick)}.`, inWords(answer)].filter((part) => part !== ``).join(` `);
const asked = ({ item, answer }: GivenAnswer): string => `${item.text}\n→ ${isAnswered(answer) ? said(answer) : t(`chat.chatLeftOpen.noAnswerYet`)}`;

const listed = (given: readonly GivenAnswer[]): string => given.map(({ item, answer }) => [`- ${item.text}`, inWords(answer)].filter((part) => part !== ``).join(` → `)).join(`\n`);

/**
 * The message: each question with its answer under it, one still unanswered said to be, so the agent can ask again; then
 * the offers to take up and the ones not to. An offer left alone is not named, and stays on the record. Undefined where
 * there is nothing to tell the agent: no answer at all, or only ones that settle by themselves (`isSettled`). With the
 * reader's own words sent along (`noted`) a no or a done is what those are about, so only skips are left unsaid.
 */
export const answersMessage = (given: readonly GivenAnswer[], noted = false): string | undefined => {
    const answered = given.filter(({ answer }) => isAnswered(answer));
    if (answered.every(noted ? isSkipped : isSettled)) {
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
