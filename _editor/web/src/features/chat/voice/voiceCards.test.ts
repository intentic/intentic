import type { CardAnswer } from "../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import { type CardWords, finalReplyOf, optionHeard, spokenCardOf } from "./voiceCards";

// A card put to a person out loud and answered out loud: how what they say back becomes the card's own answer, or nothing
// when it cannot be read as one.
const WORDS: CardWords = {
    question: (question, options) => `${question} ${options}?`,
    questions: (count) => `${count} questions`,
    permission: (action) => `Allow ${action}?`,
    plan: (title) => `Plan ${title}?`,
    or: `or`,
};
const row = (fields: Partial<ChatMessage>): ChatMessage => ({ id: 1, role: `assistant`, text: ``, ...fields });
const heard = (fields: Partial<ChatMessage>, said: string) => spokenCardOf([row(fields)], WORDS)!.answer(said);

it.each([
    [`Let's go with postgres, please.`, [`Redis`, `Postgres`], 1],
    [`Pamięć`, [`Dysk`, `Pamięć`], 1],
    // Counted, in the languages there are voices for: "the second one" also holds a "one".
    [`the second one`, [`A`, `B`, `C`], 1],
    [`Trzecia`, [`A`, `B`, `C`], 2],
    [`die erste`, [`A`, `B`], 0],
    // A long phrase with a number in it is the person's own words.
    [`two things bother me about this whole idea`, [`A`, `B`], -1],
])(`hears %j among %j as option %i`, (said, labels, index) => {
    expect(optionHeard(said, labels)).toBe(index);
});

const STORE = { question: `Which store`, header: `Store`, multiSelect: false, options: [`Redis`, `Postgres`, `Memory`].map((label) => ({ label, description: `` })) };
const asks = (...questions: (typeof STORE)[]): Partial<ChatMessage> => ({ question: { requestId: `q-1`, status: `pending`, questions } });

it(`takes a named or counted option, or the person's own words, and leaves several questions to the screen`, () => {
    expect(spokenCardOf([row(asks(STORE))], WORDS)?.text).toBe(`Which store Redis, Postgres or Memory?`);
    expect(heard(asks(STORE), `the second one`)).toEqual({ kind: `question`, answers: { "Which store": [`Postgres`] } });
    expect(heard(asks(STORE), `whatever is cheapest to run`)).toEqual({ kind: `question`, answers: { "Which store": [`whatever is cheapest to run`] } });
    expect(heard(asks({ ...STORE, multiSelect: true }), `Redis and memory`)).toMatchObject({ answers: { "Which store": [`Redis and memory`] } });
    expect(heard(asks(STORE, STORE), `Redis`)).toBeUndefined();
});

it.each<[string, CardAnswer | undefined]>([
    [`Yes, go ahead`, { kind: `permission`, decision: `once` }],
    [`Tak, zawsze`, { kind: `permission`, decision: `always` }],
    [`No.`, { kind: `permission`, decision: `deny` }],
    [`Don't do that`, { kind: `permission`, decision: `deny` }],
    [`what does it do?`, undefined],
])(`reads %j to a permission as %j`, (said, answer) => {
    expect(heard({ permission: { requestId: `p-1`, status: `pending`, toolName: `Bash`, displayName: `run the tests` } }, said)).toEqual(answer);
});

it.each<[string, CardAnswer]>([
    [`yes`, { kind: `plan`, approve: true }],
    [`keep the cookies as they are`, { kind: `plan`, approve: false, feedback: `keep the cookies as they are` }],
])(`takes %j to a plan as %j`, (said, answer) => {
    expect(heard({ plan: { requestId: `pl-1`, status: `pending`, text: `# Move auth\n\n1. a` } }, said)).toEqual(answer);
});

it(`puts no card that was answered`, () => {
    expect(spokenCardOf([row({ plan: { requestId: `pl-1`, status: `approved`, text: `# Move auth` } })], WORDS)).toBeUndefined();
});

it(`takes a turn's last words to the person as its reply, past a notice after them, and none before it answered`, () => {
    const said = [row({ text: `Looking.` }), row({ text: `Fixed.` }), row({ role: `notice`, text: `Landed.` })];
    expect([finalReplyOf(said), finalReplyOf([...said, row({ role: `user`, text: `Fix it` })])]).toEqual([`Fixed.`, undefined]);
});
