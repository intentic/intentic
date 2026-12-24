import { type CardNotice, noticesDrawn } from "./cardNotice";

const none = { failure: false, away: false, reach: false, delivery: false } satisfies Record<CardNotice, boolean>;

it(`stands the most pressing report alone, counting the rest, and draws them all once opened`, () => {
    const three = { ...none, delivery: true, reach: true, failure: true };
    expect(noticesDrawn(three, false)).toEqual({ drawn: new Set([`failure`]), folded: 2 });
    expect(noticesDrawn(three, true)).toEqual({ drawn: new Set([`failure`, `reach`, `delivery`]), folded: 0 });
    expect(noticesDrawn({ ...none, reach: true, away: true }, false).drawn).toEqual(new Set([`away`]));
    expect(noticesDrawn(none, false)).toEqual({ drawn: new Set(), folded: 0 });
});
