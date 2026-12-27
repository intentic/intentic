import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { lineOptions } from "../askOptions";

// Which questions are answered on the dock's one line, and which are read as a card first.

type Card = NonNullable<ChatMessage[`question`]>;
type Question = Card[`questions`][number];
const option = (label: string, extra: Partial<Question[`options`][number]> = {}) => ({ label, description: ``, ...extra });
const LICENCE: Question = { header: ``, question: `Which licence?`, multiSelect: false, options: [option(`MIT`), option(`GPL`)] };
const options = (questions: readonly Question[], extra: Partial<Card> = {}) => {
    const message: ChatMessage = {
        id: 1,
        role: `assistant`,
        text: ``,
        question: { requestId: `q1`, questions: [...questions], status: `pending`, ...extra },
    };
    return lineOptions({
        source: `card`,
        field: `question`,
        kind: `question`,
        key: `card:q1`,
        icon: `comments`,
        label: `Which licence?`,
        requestId: `q1`,
        message,
    });
};

it(`puts a question's options on its line where they are only names`, () => {
    expect(options([LICENCE])).toEqual({ question: `Which licence?`, labels: [`MIT`, `GPL`] });
});

it.each<[string, readonly Question[]]>([
    [`an option with a word on what it means`, [{ ...LICENCE, options: [option(`MIT`, { description: `Anyone may sell it.` }), option(`GPL`)] }]],
    [`an option with a mock-up`, [{ ...LICENCE, options: [option(`MIT`, { preview: `Permission is hereby granted` })] }]],
    [`several picks to make`, [{ ...LICENCE, multiSelect: true }]],
    [`several questions in one card`, [LICENCE, LICENCE]],
    [`more options than a line holds`, [{ ...LICENCE, options: [`a`, `b`, `c`, `d`, `e`].map((label) => option(label)) }]],
    [
        `options too long to stand beside each other`,
        [{ ...LICENCE, options: [option(`Keep the old exporter for one more release`), option(`Drop the old exporter now`)] }],
    ],
])(`leaves a question with %s to its card`, (_what, questions) => {
    expect(options(questions)).toBeUndefined();
});
