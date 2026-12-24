// Pins the card's one-notice rule (cardNotice.ts): the most pressing report stands alone under the title, the rest wait
// behind "N more", and opened they all stand in the same order.
import { type CardNotice, NOTICE_PRIORITY, noticesDrawn } from "./cardNotice";

const none = { failure: false, away: false, reach: false, delivery: false } satisfies Record<CardNotice, boolean>;
const having = (...present: CardNotice[]) => ({ ...none, ...Object.fromEntries(present.map((notice) => [notice, true])) });

it(`draws nothing and folds nothing on a card with nothing to report`, () => {
    expect(noticesDrawn(none, false)).toEqual({ drawn: new Set(), folded: 0 });
});

it(`draws a lone notice with no affordance`, () => {
    expect(noticesDrawn(having(`delivery`), false)).toEqual({ drawn: new Set([`delivery`]), folded: 0 });
});

it(`stands the most pressing notice alone and counts the rest`, () => {
    expect(noticesDrawn(having(`delivery`, `reach`, `failure`), false)).toEqual({ drawn: new Set([`failure`]), folded: 2 });
    // Work taken out of the tree outranks work that went where nobody lands it, which outranks the land's receipt.
    expect(noticesDrawn(having(`reach`, `away`), false).drawn).toEqual(new Set([`away`]));
    expect(noticesDrawn(having(`delivery`, `reach`), false).drawn).toEqual(new Set([`reach`]));
});

it(`draws every notice present once opened`, () => {
    expect(noticesDrawn(having(`delivery`, `reach`, `failure`), true)).toEqual({ drawn: new Set([`failure`, `reach`, `delivery`]), folded: 0 });
});

it(`ranks every notice once`, () => {
    expect(new Set(NOTICE_PRIORITY).size).toBe(NOTICE_PRIORITY.length);
    expect(NOTICE_PRIORITY[0]).toBe(`failure`);
});
