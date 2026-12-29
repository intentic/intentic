import { standingOf } from "./watch";

const page = { kind: `url`, url: `https://status.example`, select: `<h2>(.+)</h2>` } as const;

test(`a ready-made check stands at the first line it answered with, since it last changed`, () => {
    expect(standingOf({ source: page, watch: { armedAt: 1, value: `v2.1\nhttps://example/v2.1`, changedAt: 5, checkedAt: 9 } })).toEqual({ text: `v2.1`, since: 5, checkedAt: 9 });
    expect(standingOf({ source: page, watch: { armedAt: 1, value: `v2.1`, waiting: `the page did not answer`, changedAt: 5, checkedAt: 9 } })).toEqual({ text: `the page did not answer`, checkedAt: 9 });
    expect(standingOf({ source: page, watch: { armedAt: 1, checkedAt: 9 } })).toBeUndefined();
});

// The owner's case (2026-12-29): the row led with "job x-grow · pass 1798485780081", a script's brief for its agent.
test(`a guard's printout is no standing`, () => {
    expect(standingOf({ source: undefined, watch: { armedAt: 1, value: `job x-grow · pass 1798485780081`, changedAt: 5, checkedAt: 9 } })).toBeUndefined();
});
