import "@intentic/testing/dom";
import { InputHistory, inputHistoryFor, type RecallStep, recallStep } from "./inputHistory";

// ↑, ↓ and Escape in the composer: the arrows walk the caret to the draft's edge first and recall only from there, and
// what recall displaced always comes back.
let made = 0;
const historyOf = (...sent: string[]): InputHistory => {
    const history = new InputHistory(`history-${(made += 1)}`);
    sent.forEach((text) => history.record(text));
    return history;
};
const text = (words: string): RecallStep => ({ kind: `text`, text: words });
const caret = (at: number): RecallStep => ({ kind: `caret`, at });
/** Everything the ring recalls, newest first. */
const recalled = (history: InputHistory): string[] => {
    const all: string[] = [];
    for (let entry = history.previous(``); entry !== undefined; entry = history.previous(``)) {
        all.push(entry);
    }
    return all;
};

// Long enough to wrap over several rows while still being one line of text.
const WRAPPED = `please review the diff and tell me whether the caching layer still makes sense`;

it(`walks back through what was sent, forward again, and hands the displaced draft back`, () => {
    const history = historyOf(`one`, `two`);
    const step = (key: string, draft: string, at: number): RecallStep | undefined => recallStep(history, key, draft, at);
    // Inside a wrapped draft ↑ moves rather than pastes.
    expect(step(`ArrowUp`, WRAPPED, 40)).toEqual(caret(0));
    expect(history.recalling).toBe(false);
    expect(step(`ArrowUp`, WRAPPED, 0)).toEqual(text(`two`));
    // The end, where recall leaves the caret, keeps ↑ cycling; moved by the reader, it steps to the edge first.
    expect(step(`ArrowUp`, `two`, 2)).toEqual(caret(0));
    expect(step(`ArrowUp`, `two`, 3)).toEqual(text(`one`));
    // At the oldest the key is the browser's.
    expect(step(`ArrowUp`, `one`, 3)).toBeUndefined();
    expect(step(`ArrowDown`, `one`, 1)).toEqual(caret(3));
    expect(step(`ArrowDown`, `one`, 3)).toEqual(text(`two`));
    expect(step(`ArrowDown`, `two`, 3)).toEqual(text(WRAPPED));
    expect(history.recalling).toBe(false);
    step(`ArrowUp`, `half-typed`, 0);
    expect(step(`Escape`, `two`, 1)).toEqual(text(`half-typed`));
});

it.each([
    [`ArrowUp`, `first\nsecond\nthird`, 8, `inside a draft of several lines`],
    [`ArrowDown`, `first\nsecond\nthird`, 8, `inside a draft of several lines`],
    [`ArrowDown`, WRAPPED, 40, `over the reader's own text`],
    [`Escape`, WRAPPED, 40, `over the reader's own text`],
])(`leaves %s to the browser %#: %s`, (key, draft, at) => {
    expect(recallStep(historyOf(`one`), key, draft, at)).toBeUndefined();
});

it(`trims, skips blanks, folds a repeat, and keeps the newest hundred`, () => {
    expect(recalled(historyOf(`  one  `, `   `, `one`, `two`, `one`))).toEqual([`one`, `two`, `one`]);
    const sent = Array.from({ length: 105 }, (_, at) => `m${at}`);
    expect(recalled(historyOf(...sent))).toEqual(sent.slice(5).toReversed());
});

it(`ends recall when a message is sent, so the stale draft cannot come back`, () => {
    const history = historyOf(`one`);
    history.previous(`draft`);
    history.record(`two`);
    expect([history.next(), history.cancel(), history.previous(``)]).toEqual([undefined, undefined, `two`]);
});

it(`keeps one ring per sandbox across a reload, and starts empty on what it cannot read`, () => {
    inputHistoryFor(`a`).record(`only in a`);
    expect([recalled(inputHistoryFor(`a`)), recalled(inputHistoryFor(`b`))]).toEqual([[`only in a`], []]);
    new InputHistory(`kept`).record(`one`);
    expect(recalled(new InputHistory(`kept`))).toEqual([`one`]);
    for (const [stored, read] of [[`{not json`, []], [`{"entries":["one"]}`, []], [`["one",7]`, [`one`]]] as const) {
        localStorage.setItem(`stored`, stored);
        expect(recalled(new InputHistory(`stored`))).toEqual([...read]);
    }
});
