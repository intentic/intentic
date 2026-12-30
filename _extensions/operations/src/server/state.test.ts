import type { FeedProblem } from "./feeds.js";
import { after, beforeOf, type Reading, type State, stateOptions, type Watched } from "./state.js";

/* When a problem opens, stays the same one, and closes. */

const MIN = 60_000;
const watched = (rest: Partial<Watched> = {}): Watched => ({ key: `check:infra:Status`, where: `Status`, severity: `danger`, title: `Status`, holdMs: 5 * MIN, ...rest });
const live = new Set([`check:infra:Status`, `feed:platform`]);
const round = (state: State, minute: number, ...readings: Reading[]): State => after(state, readings, live, minute * MIN);
const bad: Reading = { watched: watched(), faults: [`Answered HTTP 503`] };
const good: Reading = { watched: watched(), faults: [] };

test(`a check is told once it has been wrong long enough, dated from the first fault, and closed once right as long`, () => {
    let state = round(stateOptions.fallback(), 10, bad);
    expect(state.open).toEqual([]);
    state = round(state, 14, bad);
    expect(state.open).toEqual([]);
    state = round(state, 15, bad);
    expect(state.open).toMatchObject([{ title: `Status`, detail: `Answered HTTP 503`, since: 10 * MIN }]);
    const opened = state.open[0]!;
    // Up for a moment, then down again: the same problem.
    state = round(round(state, 16, good), 17, bad);
    expect(state.open).toEqual([opened]);
    state = round(state, 18, good);
    expect(round(state, 22, good).open).toHaveLength(1);
    state = round(state, 23, good);
    expect(state.open).toEqual([]);
    // Wrong again later: another occurrence.
    state = round(round(state, 40, bad), 45, bad);
    expect(state.open[0]?.id).not.toBe(opened.id);
});

test(`one bad read between good ones is nobody's problem`, () => {
    let state = round(stateOptions.fallback(), 1, bad);
    state = round(state, 2, good);
    state = round(state, 7, bad);
    expect(state.open).toEqual([]);
});

test(`a feed's problems open and close as it lists them, stand while it cannot be read, and one with no time keeps its first`, () => {
    const feed = (problems: readonly FeedProblem[] | undefined, faults: readonly string[] = []): Reading => ({ watched: watched({ key: `feed:platform`, where: `platform`, severity: `warning`, title: `platform cannot be read`, holdMs: 15 * MIN }), faults, problems });
    const dated: FeedProblem = { id: `capacity`, severity: `danger`, title: `Out of machines`, detail: `50 of 50`, since: 3 * MIN };
    const undated: FeedProblem = { id: `disk`, severity: `warning`, title: `Disk`, detail: `` };
    let state = round(stateOptions.fallback(), 10, feed([dated, undated]));
    expect(state.open.map(({ told, since }) => [told, since])).toEqual([[`capacity`, 3 * MIN], [`disk`, 10 * MIN]]);
    const ids = state.open.map(({ id }) => id);
    state = round(state, 11, feed([dated, undated]));
    expect(state.open.map(({ id }) => id)).toEqual(ids);
    state = round(round(state, 12, feed(undefined, [`Answered HTTP 500`])), 27, feed(undefined, [`Answered HTTP 500`]));
    expect(state.open.map(({ title }) => title)).toEqual([`platform cannot be read`, `Out of machines`, `Disk`]);
    state = round(state, 28, feed([{ ...dated, since: 20 * MIN }]));
    expect(state.open.filter(({ told }) => told !== undefined)).toMatchObject([{ told: `capacity`, since: 20 * MIN }]);
    expect(ids).not.toContain(state.open.find(({ told }) => told === `capacity`)?.id);
});

test(`what is no longer watched leaves with its problems, and what was kept about them`, () => {
    let state = round(round(stateOptions.fallback(), 1, bad), 6, bad);
    const id = state.open[0]!.id;
    state = { ...state, hidden: [id], closings: { [id]: { step: `renew it` }, [`${id}_2`]: { step: `renew it again` } } };
    expect(round(state, 7).hidden).toEqual([id]);
    expect(round(state, 7).closings).toEqual(state.closings);
    expect(after(state, [], new Set(), 8 * MIN)).toEqual(stateOptions.fallback());
});

test(`a problem that closes leaves what its last agent came to for the next time, one nobody was on leaves what stood, and a month later it is forgotten`, () => {
    const during = round(round(stateOptions.fallback(), 1, bad), 6, bad);
    const first = during.open[0]!;
    const said = { ...during, closings: { [first.id]: { why: `Unclear.` }, [`${first.id}_2`]: { step: `Renew it.` } } };
    const over = round(round(said, 7, good), 12, good);
    expect(over).toMatchObject({ open: [], closings: {} });
    expect(beforeOf(over, first)).toEqual({ conversationId: `${first.id}_2`, closedAt: 12 * MIN, closing: { step: `Renew it.` } });
    const again = round(round(over, 20, bad), 25, bad);
    expect(again.open[0]?.id).not.toBe(first.id);
    expect(beforeOf(again, again.open[0]!)?.closing).toEqual({ step: `Renew it.` });
    const overAgain = round(round(again, 26, good), 31, good);
    expect(beforeOf(overAgain, first)?.closing).toEqual({ step: `Renew it.` });
    expect(beforeOf(round(overAgain, 32 * 24 * 60), first)).toBeUndefined();
});

test(`the bare steps kept until 2026-12-30 are read as what they were`, () => {
    const read = stateOptions.parse({ ownerSteps: { "ops-1": `Press Run.`, "ops-2": `No action is needed. It shipped.` } });
    expect(read).toEqual({ ...stateOptions.fallback(), closings: { "ops-1": { step: `Press Run.` }, "ops-2": { clears: {}, why: `It shipped.` } } });
});
