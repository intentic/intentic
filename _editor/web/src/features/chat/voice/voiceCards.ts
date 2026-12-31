import { planParts } from "@intentic/sandbox-contract/text/title";
import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import type { CardAnswer, QuestionPicks } from "../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import { cardWord } from "../../../models/voice/wakeWord";

// A card the agent is waiting on, said out loud and answered out loud, for a person talking to it hands-free: the
// question with its options, the tool it wants, the plan it made. What they say next is read as the answer where it can
// be (an option named or counted, a yes or a no) rather than queued as a message behind a card nobody answered. Pure:
// the words come in from the caller's language table, the answer goes out as the card's own reply.
//
// SEVERAL QUESTIONS ARE ASKED ONE AT A TIME (2026-12-31). A card of two was announced ("it has 2 questions for you on
// screen") and could be answered by hand alone, so a person who went on talking to it was told they were not understood. The
// first question nothing is picked for is the one asked; what is said back is kept beside what was picked by hand
// (answerAloud.ts), and the last one's answer sends the card.

/** The words a card is said with, in the reader's language (i18n `chat.voiceCards`). */
export interface CardWords {
    readonly question: (question: string, options: string) => string;
    /** The first of several, saying how many there are. */
    readonly questions: (count: number, first: string) => string;
    readonly permission: (action: string) => string;
    readonly plan: (title: string) => string;
    readonly or: string;
}

/** What is asked, as it reads on screen while it is asked aloud; `options` is what may be picked. */
export interface Asks {
    readonly question: string;
    readonly options: readonly string[];
}

/** What one of a card's several questions was answered with, for its place on the card: labels it offers, or the person's own words. */
export interface AnswerPart {
    readonly index: number;
    readonly labels: readonly string[];
    readonly words: string | undefined;
}

/** What was said back, as the card takes it: its whole answer, or one of several questions' (`part`). */
export type HeardAnswer = { readonly whole: CardAnswer; readonly part?: undefined } | { readonly part: AnswerPart; readonly whole?: undefined };

export interface SpokenCard {
    readonly requestId: string;
    readonly kind: `question` | `permission` | `plan`;
    /** Which of its questions is put to the person, counted from nought; the count where every one has its answer. */
    readonly step: number;
    /** What is said to put it to the person; "" where there is nothing left to ask. */
    readonly text: string;
    readonly asks: Asks | undefined;
    /** What they said back; undefined when it cannot be read as an answer (a mumble to a yes-or-no). */
    readonly answer: (heard: string) => HeardAnswer | undefined;
    /** What they said picks one of the card's own choices, rather than being words that could as well be about something else. */
    readonly picks: (heard: string) => boolean;
}

// Lowercased, accents and punctuation gone, one space between words: how a heard phrase and a label are compared.
const plain = (text: string): string =>
    text
        .normalize(`NFD`)
        .replaceAll(/\p{Diacritic}/gu, ``)
        .toLowerCase()
        .replaceAll(/[^\p{L}\p{N}\s]/gu, ` `)
        .replaceAll(/\s+/gu, ` `)
        .trim();

// The answers that open with a yes or a no, in the languages there are voices for. Matched on the phrase's first words,
// already plain.
const YES = /^(yes|yeah|yep|sure|ok|okay|allow|approve|go ahead|do it|tak|jasne|dobrze|zgoda|pewnie|ok|ja|jawohl|si|claro|oui|d accord|sim|va bene|certo)\b/u;
const NO = /^(no|nope|deny|don ?t|do not|stop|cancel|nie|nein|non|nao|niet)\b/u;
const ALWAYS = /\b(always|every time|zawsze|immer|siempre|toujours|sempre)\b/u;

// Counting words, for "the second one": the index each names.
const ORDINALS: readonly RegExp[] = [
    /\b(first|one|1|pierwsz\w*|jeden|jedna|erste\w*|eins|primer\w*|uno|premier\w*|primeir\w*|prim\w*)\b/u,
    /\b(second|two|2|drug\w*|dwa|dwie|zweite\w*|zwei|segund\w*|dos|deuxieme|deux|second\w*|due)\b/u,
    /\b(third|three|3|trzeci\w*|trzy|dritte\w*|drei|tercer\w*|tres|troisieme|trois|terz\w*|tre)\b/u,
    /\b(fourth|four|4|czwart\w*|cztery|vierte\w*|vier|cuart\w*|cuatro|quatrieme|quatre|quart\w*|quattro)\b/u,
];

// What a label is known by: less what stands beside it in brackets ("Redis (Recommended)"), unless that is all there is.
const named = (label: string): string => plain(label.replaceAll(/\([^)]*\)/gu, ` `)) || plain(label);

// Said against an option as readily as for it, so a phrase with one of these in it is the person's own to word.
const AGAINST = /\b(not|don t|nie|nicht|kein\w*|pas|sauf|except|instead|zamiast|statt|tranne)\b/u;

const wordCount = (said: string): number => said.split(` `).filter((word) => word !== ``).length;

/** Every offered label the phrase says, whole words only: a label "C" is not said by saying "second". */
const labelsSaid = (said: string, labels: readonly string[]): readonly number[] => {
    const padded = ` ${said} `;
    const names = labels.map(named);
    const found = names.flatMap((name, index) => (name !== `` && padded.includes(` ${name} `) ? [index] : []));
    // "YouTube Music" says "YouTube" too, and means the longer.
    return found.filter((index) => !found.some((other) => other !== index && names[other]!.length > names[index]!.length && ` ${names[other]} `.includes(` ${names[index]} `)));
};

// The phrase less the labels it says: what the person put around them.
const around = (said: string, labels: readonly string[]): string => labels.reduce((left, label) => left.replace(` ${named(label)} `, ` `), ` ${said} `).trim();

/** Which offered label the phrase names: said outright, or counted ("the second one"); -1 for none, or for more than one. */
export const optionHeard = (heard: string, labels: readonly string[]): number => {
    const said = plain(heard);
    if (said === ``) {
        return -1;
    }
    const found = labelsSaid(said, labels);
    if (found.length > 0) {
        const only = found.length === 1 ? found[0]! : -1;
        return only !== -1 && !AGAINST.test(around(said, [labels[only]!])) ? only : -1;
    }
    // Part of a label, where only one has it: "local file" for "A local file on this machine".
    const parts = said.length < 4 ? [] : labels.flatMap((label, index) => (` ${named(label)} `.includes(` ${said} `) ? [index] : []));
    if (parts.length === 1) {
        return parts[0]!;
    }
    // Only a short phrase counts: "the second one" picks; "two things bother me about this" is the person's own words.
    if (wordCount(said) > 4 || AGAINST.test(said)) {
        return -1;
    }
    // The highest first, since "the second one" also holds a "one".
    for (let index = Math.min(labels.length, ORDINALS.length) - 1; index >= 0; index -= 1) {
        if (ORDINALS[index]!.test(said)) {
            return index;
        }
    }
    return -1;
};

const listed = (labels: readonly string[], or: string): string =>
    labels.length <= 1 ? (labels[0] ?? ``) : `${labels.slice(0, -1).join(`, `)} ${or} ${labels.at(-1)}`;

/** Words past the name of an option that are more than the way it was asked for: "Redis, but only for the sessions". */
const TELLING_WORDS = 3;

// What the person said to one question: an option it offers, all of those it takes several of, or their own words, which
// every question takes. Undefined for nothing said.
const heardFor = ({ options, multiSelect }: AskQuestion, heard: string): Omit<AnswerPart, `index`> | undefined => {
    const said = plain(heard);
    if (said === ``) {
        return undefined;
    }
    const labels = options.map((option) => option.label);
    const one = optionHeard(heard, labels);
    const several = multiSelect ? labelsSaid(said, labels).map((index) => labels[index]!) : [];
    const chosen = several.length > 1 && !AGAINST.test(around(said, several)) ? several : one === -1 ? [] : [labels[one]!];
    const telling = wordCount(around(said, chosen)) > TELLING_WORDS + chosen.length - 1;
    if (chosen.length === 0 || (telling && !multiSelect)) {
        return { labels: [], words: heard.trim() };
    }
    return { labels: chosen, words: telling ? heard.trim() : undefined };
};

const picksOf = ({ labels, words }: Omit<AnswerPart, `index`>): string[] => [...labels, ...(words === undefined ? [] : [words])];

const spokenQuestion = (message: ChatMessage, words: CardWords, pickedOn: (requestId: string) => QuestionPicks): SpokenCard | undefined => {
    const asked = message.question;
    if (asked?.status !== `pending`) {
        return undefined;
    }
    const { questions, requestId } = asked;
    const picked = questions.length === 1 ? {} : pickedOn(requestId);
    const answers = picked.answers ?? {};
    const waiting = questions.flatMap((question, index) => ((answers[question.question] ?? []).length === 0 ? [index] : []));
    const step = waiting[0] ?? questions.length;
    const now = questions[step];
    if (now === undefined) {
        // Every one picked by hand, and not sent: what is left to say is that it may go.
        const sends = (heard: string): boolean => cardWord(heard) === `send`;
        return { requestId, kind: `question`, step, text: ``, asks: undefined, answer: (heard) => (sends(heard) ? { whole: { kind: `question`, ...picked } } : undefined), picks: sends };
    }
    const labels = now.options.map((option) => option.label);
    const text = labels.length === 0 ? now.question : words.question(now.question, listed(labels, words.or));
    return {
        requestId,
        kind: `question`,
        step,
        text: questions.length > 1 && waiting.length === questions.length ? words.questions(questions.length, text) : text,
        asks: { question: now.question, options: labels },
        answer: (heard) => {
            const part = heardFor(now, heard);
            if (part === undefined) {
                return undefined;
            }
            return waiting.length > 1
                ? { part: { index: step, ...part } }
                : { whole: { kind: `question`, ...picked, answers: { ...answers, [now.question]: picksOf(part) } } };
        },
        picks: (heard) => (heardFor(now, heard)?.labels.length ?? 0) > 0,
    };
};

const spokenPermission = (message: ChatMessage, words: CardWords): SpokenCard | undefined => {
    const asked = message.permission;
    if (asked?.status !== `pending`) {
        return undefined;
    }
    const text = words.permission(asked.title ?? asked.displayName ?? asked.toolName);
    return {
        requestId: asked.requestId,
        kind: `permission`,
        step: 0,
        text,
        asks: { question: text, options: [] },
        answer: (heard) => {
            const said = plain(heard);
            if (YES.test(said)) {
                return { whole: { kind: `permission`, decision: ALWAYS.test(said) ? `always` : `once` } };
            }
            return NO.test(said) ? { whole: { kind: `permission`, decision: `deny` } } : undefined;
        },
        picks: () => true,
    };
};

const spokenPlan = (message: ChatMessage, words: CardWords): SpokenCard | undefined => {
    const asked = message.plan;
    if (asked?.status !== `pending`) {
        return undefined;
    }
    const text = words.plan(planParts(asked.text).title ?? ``);
    return {
        requestId: asked.requestId,
        kind: `plan`,
        step: 0,
        text,
        asks: { question: text, options: [] },
        // Anything but a yes is what to change, which a plan takes as the reason it was not approved.
        answer: (heard) => {
            const said = plain(heard);
            if (said === ``) {
                return undefined;
            }
            return { whole: YES.test(said) && !NO.test(said) ? { kind: `plan`, approve: true } : { kind: `plan`, approve: false, feedback: heard.trim() } };
        },
        picks: (heard) => YES.test(plain(heard)) || NO.test(plain(heard)),
    };
};

/** The newest card still waiting that can be put to a person by voice, or undefined; `pickedOn` is what a card has picked on it so far. */
export const spokenCardOf = (messages: readonly ChatMessage[], words: CardWords, pickedOn: (requestId: string) => QuestionPicks = () => ({})): SpokenCard | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        const card = spokenQuestion(message, words, pickedOn) ?? spokenPermission(message, words) ?? spokenPlan(message, words);
        if (card !== undefined) {
            return card;
        }
    }
    return undefined;
};

/** The reply a finished turn ends with: its last words to the person, which is what a spoken answer is made from. */
export const finalReplyOf = (messages: readonly ChatMessage[]): string | undefined => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        if (message.role === `user`) {
            return undefined;
        }
        if (message.role === `assistant` && message.text.trim() !== ``) {
            return message.text;
        }
    }
    return undefined;
};
