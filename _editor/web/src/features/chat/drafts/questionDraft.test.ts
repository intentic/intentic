import "@intentic/testing/dom";
import { ATTACHMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import { freshImport } from "@intentic/testing/bun";
import { answerStarted, clearQuestionDraft, type DraftQuestionShape, forgetQuestionFiles, OTHER_LABEL, questionFiles, readQuestionDraft, writeQuestionDraft } from "./questionDraft";

// The picks a question card keeps across a reload: found by the same request and no other, and only those the live card
// would still accept, while typed words always survive.
beforeEach(() => localStorage.clear());

const asked = (multiSelect: boolean, ...labels: string[]): DraftQuestionShape => ({ multiSelect, options: labels.map((label) => ({ label })) });
const CARD = [asked(false, `Postgres`, `SQLite`), asked(true, `Yes`, `No`), asked(false, `Now`)];
const EMPTY = { selections: {}, otherTexts: {} };
const SHOT = { 0: [{ name: `shot.png`, path: `${ATTACHMENTS_DIR}/a/shot.png` }] };

it.each([
    [`every pick the card still offers, Other among several`, { selections: { 0: [`Postgres`], 1: [`Yes`, `No`, OTHER_LABEL] }, otherTexts: { 1: `it depends` } }, undefined],
    [`one pick of a single-choice question, and the words beside it`, { selections: { 0: [`Postgres`, OTHER_LABEL] }, otherTexts: { 0: `use Redis` } }, { selections: { 0: [`Postgres`] }, otherTexts: { 0: `use Redis` } }],
    [`no pick whose option left the card`, { selections: { 0: [`MySQL`] }, otherTexts: {} }, EMPTY],
    [`the files uploaded for a free-text row`, { selections: { 0: [OTHER_LABEL] }, otherTexts: {}, otherFiles: SHOT }, undefined],
])(`gives back %s`, (_name, draft, kept) => {
    writeQuestionDraft(`req-a`, draft);
    expect([readQuestionDraft(`req-a`, CARD), readQuestionDraft(`req-b`, CARD)]).toEqual([kept ?? draft, EMPTY]);
    clearQuestionDraft(`req-a`);
    expect(readQuestionDraft(`req-a`, CARD)).toEqual(EMPTY);
});

// A typed answer stored as a number once came back as one, and the card's check for a started answer threw on it.
it(`starts a card empty when its stored draft is not the shape this build writes`, () => {
    localStorage.setItem(`intentic.questionDraft.req-a`, JSON.stringify({ selections: { 0: [`Postgres`] }, otherTexts: { 0: 42 }, savedAt: Date.now() }));
    expect(readQuestionDraft(`req-a`, CARD)).toEqual(EMPTY);
});

it(`sweeps drafts older than a week at load, and keeps the rest`, async () => {
    const [stale, fresh] = [`intentic.questionDraft.old`, `intentic.questionDraft.new`];
    localStorage.setItem(stale, JSON.stringify({ ...EMPTY, savedAt: Date.now() - 8 * 86_400_000 }));
    localStorage.setItem(fresh, JSON.stringify({ ...EMPTY, savedAt: Date.now() }));
    await freshImport<typeof import("./questionDraft")>("./questionDraft", import.meta.url);
    expect([localStorage.getItem(stale), localStorage.getItem(fresh)]).toEqual([null, expect.any(String)]);
});

// Dismiss asks first once an answer is under way.
it.each([
    [EMPTY, false],
    [{ selections: { 0: [] }, otherTexts: { 1: `  ` }, otherFiles: { 0: [] } }, false],
    [{ selections: { 1: [`Yes`] }, otherTexts: {} }, true],
    [{ selections: {}, otherTexts: { 0: `the MIT one` } }, true],
    [{ ...EMPTY, otherFiles: SHOT }, true],
])(`reads %j as an answer started: %p`, (draft, started) => {
    expect(answerStarted(draft)).toBe(started);
});

it(`hands every drawing of a card the same row's files, and lets them go once the card is settled`, () => {
    const files = questionFiles(`req-a`, 0);
    files.value = [{ id: `u1`, ...SHOT[0][0]!, status: `uploading`, progress: 0 }];
    expect(questionFiles(`req-a`, 0)).toBe(files);
    expect([questionFiles(`req-a`, 1).value, questionFiles(`req-ab`, 0).value]).toEqual([[], []]);
    forgetQuestionFiles(`req-a`);
    expect(questionFiles(`req-a`, 0).value).toEqual([]);
});
