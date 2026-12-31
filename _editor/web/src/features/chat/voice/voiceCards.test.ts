import type { CardAnswer } from "../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../models/conversations/transcript/transcript";
import { type CardWords, finalReplyOf, optionHeard, spokenCardOf } from "./voiceCards";

// A card put to a person out loud and answered out loud: how what they say back becomes the card's own answer, or nothing
// when it cannot be read as one.
const WORDS: CardWords = {
    question: (question, options) => `${question} ${options}?`,
    questions: (count, first) => `${count} questions. ${first}`,
    permission: (action) => `Allow ${action}?`,
    plan: (title) => `Plan ${title}?`,
    or: `or`,
};
const row = (fields: Partial<ChatMessage>): ChatMessage => ({ id: 1, role: `assistant`, text: ``, ...fields });
const heard = (fields: Partial<ChatMessage>, said: string) => spokenCardOf([row(fields)], WORDS)!.answer(said)?.whole;

it.each([
    [`Let's go with postgres, please.`, [`Redis`, `Postgres`], 1],
    [`Pamięć`, [`Dysk`, `Pamięć`], 1],
    // Counted, in the languages there are voices for: "the second one" also holds a "one".
    [`the second one`, [`A`, `B`, `C`], 1],
    [`Trzecia`, [`A`, `B`, `C`], 2],
    [`die erste`, [`A`, `B`], 0],
    // A long phrase with a number in it is the person's own words.
    [`two things bother me about this whole idea`, [`A`, `B`], -1],
    // Known by its name, whatever stands beside it in brackets, and by a part of it only one has.
    [`Na YouTube Music.`, [`YouTube`, `YouTube Music (zalecane)`], 1],
    [`plik lokalny`, [`Film z YouTube`, `Plik lokalny na Jurku`], 1],
    // Said against, or beside another: the person's own words, whole.
    [`not Redis`, [`Redis`, `Postgres`], -1],
    [`Nie ten drugi`, [`A`, `B`], -1],
    [`Redis or maybe Postgres`, [`Redis`, `Postgres`], -1],
    [`Nie teraz`, [`Teraz`, `Nie teraz`], 1],
])(`hears %j among %j as option %i`, (said, labels, index) => {
    expect(optionHeard(said, labels)).toBe(index);
});

const STORE = { question: `Which store`, header: `Store`, multiSelect: false, options: [`Redis`, `Postgres`, `Memory`].map((label) => ({ label, description: `` })) };
const asks = (...questions: (typeof STORE)[]): Partial<ChatMessage> => ({ question: { requestId: `q-1`, status: `pending`, questions } });

it(`takes a named or counted option, or the person's own words where they say more than one`, () => {
    expect(spokenCardOf([row(asks(STORE))], WORDS)?.text).toBe(`Which store Redis, Postgres or Memory?`);
    expect(heard(asks(STORE), `the second one`)).toEqual({ kind: `question`, answers: { "Which store": [`Postgres`] } });
    expect(heard(asks(STORE), `whatever is cheapest to run`)).toEqual({ kind: `question`, answers: { "Which store": [`whatever is cheapest to run`] } });
    expect(heard(asks(STORE), `Redis, but only for the sessions`)).toEqual({ kind: `question`, answers: { "Which store": [`Redis, but only for the sessions`] } });
    expect(heard(asks({ ...STORE, multiSelect: true }), `Redis and memory`)).toMatchObject({ answers: { "Which store": [`Redis`, `Memory`] } });
    expect(heard(asks({ ...STORE, options: [] }), `the big one`)).toMatchObject({ answers: { "Which store": [`the big one`] } });
    expect(spokenCardOf([row(asks({ ...STORE, options: [] }))], WORDS)?.text).toBe(`Which store`);
});

// 2026-12-31: a card of two questions was announced and left to the screen, so nothing said to it was ever an answer.
it(`asks several questions one at a time, past those picked by hand, and sends the card with the last one's answer`, () => {
    const card = asks(STORE, { ...STORE, question: `Which region` }, { ...STORE, question: `Which plan`, options: [] });
    const asked = (answers: Record<string, string[]>) => spokenCardOf([row(card)], WORDS, () => ({ answers }))!;
    const first = asked({});
    expect([first.step, first.text, first.asks?.question]).toEqual([0, `3 questions. Which store Redis, Postgres or Memory?`, `Which store`]);
    expect(first.answer(`Postgres`)).toEqual({ part: { index: 0, labels: [`Postgres`], words: undefined } });
    expect(first.answer(`somewhere cheap`)).toEqual({ part: { index: 0, labels: [], words: `somewhere cheap` } });
    const later = asked({ "Which store": [`Redis`], "Which region": [`Memory`] });
    expect([later.step, later.text]).toEqual([2, `Which plan`]);
    expect(later.answer(`the free one`)?.whole).toEqual({ kind: `question`, answers: { "Which store": [`Redis`], "Which region": [`Memory`], "Which plan": [`the free one`] } });
    // Every one picked by hand and not sent yet: nothing left to ask, and the word that sends it.
    const done = { "Which store": [`Redis`], "Which region": [`Memory`], "Which plan": [`Free`] };
    expect([asked(done).text, asked(done).answer(`send it`)?.whole, asked(done).answer(`the weather`)]).toEqual([``, { kind: `question`, answers: done }, undefined]);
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
