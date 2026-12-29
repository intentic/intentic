import "@intentic/testing/dom";
import { readdirSync, readFileSync } from "node:fs";
import { LEFT_OPEN_DO_WITH, LEFT_OPEN_NO_ANSWER, leftOpenInMessage, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { questionFiles } from "../../drafts/questionDraft";
import { answersMessage, forgetLeftAnswers, isAnswered, leftAnswer, leftFilesAt, picksOf, setLeftAnswer } from "./leftAnswers";

const DROP: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Should the old column be dropped?` };
const WHICH: LeftOpenItem = { id: `q2`, kind: `owner`, asks: `open`, text: `Which account should it use: work or personal?` };
const SIGN: LeftOpenItem = { id: `q3`, kind: `owner`, text: `Sign in to the registry` };
const DOCS: LeftOpenItem = { id: `w1`, kind: `work`, text: `Describe it in the guide` };

it(`offers what one press can answer, by what is asked`, () => {
    expect([DROP, WHICH, SIGN, DOCS].map(picksOf)).toEqual([[`yes`, `no`, `decide`, `skip`], [`decide`, `skip`], [`done`, `doIt`, `skip`], [`do`, `skip`]]);
    // An older sandbox does not say an item is a question; its words do.
    expect(picksOf({ id: `q4`, kind: `owner`, text: `Drop the old column?` })).toEqual([`decide`, `skip`]);
});

it(`takes answering another agent's card as an errand, including one an older record filed as open`, () => {
    const item: LeftOpenItem = { id: `q5`, kind: `owner`, asks: `open`, text: `answer fawn-8r92's approval card for deleting its leftover test files on jurek` };
    expect(picksOf(item)).toEqual([`done`, `doIt`, `skip`]);
});

it(`keeps an answer until it is sent, and says it beside its question`, () => {
    setLeftAnswer(`c1`, DROP, { pick: `yes`, words: `` });
    setLeftAnswer(`c1`, WHICH, { pick: undefined, words: ` the work one ` });
    setLeftAnswer(`c1`, SIGN, { pick: `doIt`, words: `the key is in the vault` });
    // Another conversation asking the same is another question.
    expect(isAnswered(leftAnswer(`c2`, DROP))).toBe(false);
    const items = [DROP, WHICH, SIGN];
    expect(answersMessage(items.map((item) => ({ item, answer: leftAnswer(`c1`, item) })))).toBe(
        [
            `Should the old column be dropped?\n→ Yes.`,
            `Which account should it use: work or personal?\n→ the work one`,
            `Sign in to the registry\n→ You do it. the key is in the vault`,
        ].join(`\n\n`),
    );
    forgetLeftAnswers(`c1`, items);
    expect(items.map((item) => isAnswered(leftAnswer(`c1`, item)))).toEqual([false, false, false]);
});

// A password typed into a row and then a reload: it has to be typed again, rather than be found in the browser.
it(`holds a secret's value on this page alone, and names the files that go with an answer`, () => {
    const SUDO: LeftOpenItem = { id: `s1`, kind: `owner`, secret: true, text: `Give the sudo password` };
    expect([picksOf(SUDO), leftAnswer(`c1`, SUDO)]).toEqual([[`skip`], { pick: undefined, words: ``, secret: `` }]);
    setLeftAnswer(`c1`, SUDO, { pick: undefined, words: ``, secret: `hunter2` });
    expect(isAnswered(leftAnswer(`c1`, SUDO))).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain(`hunter2`);
    const files = questionFiles(leftFilesAt(`c1`, WHICH), 0);
    files.value = [{ id: `f1`, name: `accounts.png`, path: `/up/accounts.png`, status: `done`, progress: 1 }];
    setLeftAnswer(`c1`, WHICH, { pick: undefined, words: `the second one` });
    expect(answersMessage([{ item: WHICH, answer: leftAnswer(`c1`, WHICH) }])).toBe(`${WHICH.text}\n→ the second one (accounts.png)`);
    expect(JSON.stringify({ ...localStorage })).toContain(`/up/accounts.png`);
    forgetLeftAnswers(`c1`, [SUDO, WHICH]);
    expect([SUDO, WHICH].map((item) => isAnswered(leftAnswer(`c1`, item)))).toEqual([false, false]);
});

it(`says which question it leaves unanswered, names no offer left alone, and says nothing for offers only turned down`, () => {
    const none = { pick: undefined, words: `  ` };
    const skipped = { item: DOCS, answer: { pick: `skip`, words: `` } } as const;
    expect(answersMessage([{ item: DROP, answer: none }, { item: SIGN, answer: { pick: `done`, words: `` } }, { item: DOCS, answer: none }])).toBe(
        `Should the old column be dropped?\n→ No answer yet.\n\nSign in to the registry\n→ Done.`,
    );
    expect(answersMessage([{ item: DROP, answer: none }, skipped])).toBeUndefined();
});

it(`reads a sent selection back across a multiline note, stopping before skips and the reader's own list`, () => {
    const next: LeftOpenItem = { id: `w2`, kind: `work`, text: `${DOCS.text} → Examples` };
    const skipped: LeftOpenItem = { id: `w3`, kind: `work`, text: `Add a screenshot` };
    const message = answersMessage([
        { item: DROP, answer: { pick: `yes`, words: `` } },
        { item: SIGN, answer: { pick: undefined, words: `` } },
        { item: DOCS, answer: { pick: `do`, words: `Keep it short.\nOne sentence.` } },
        { item: next, answer: { pick: `do`, words: `` } },
        { item: skipped, answer: { pick: `skip`, words: `` } },
    ]);
    const sent = leftOpenInMessage(`${message}\n\nFor later:\n- ${skipped.text}`, [DROP, SIGN, DOCS, next, skipped]);
    expect([...sent.keys()]).toEqual([DROP.id, DOCS.id, next.id]);
    expect(sent.get(next.id)).toEqual({ pick: `do` });
});

// The sandbox reads the message back, and tells an item with no answer by these words (its left-open-read.ts readBack).
it(`marks unanswered questions and selected work in words the sandbox knows, in every language`, () => {
    const locales = new URL(`../../../../app/i18n/locales/`, import.meta.url);
    const words = readdirSync(locales).map(
        (file): { noAnswerYet: string; doWith: string } => JSON.parse(readFileSync(new URL(file, locales), `utf8`)).chat.chatLeftOpen,
    );
    expect(words.map(({ noAnswerYet }) => noAnswerYet).toSorted()).toEqual(LEFT_OPEN_NO_ANSWER.toSorted());
    expect(words.map(({ doWith }) => doWith).toSorted()).toEqual(LEFT_OPEN_DO_WITH.map((heading) => `${heading}\n{items}`).toSorted());
});
