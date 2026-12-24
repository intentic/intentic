// The press bar's one reading line, picked in one place (commitBar.ts). Pinned: exactly one case wins, most pressing
// first (a commit was said twice, in two wordings, on 10-19).
import { barLine, type BarFacts, pressState } from "./commitBar";
import type { RunLine } from "./runLine";

const rest: BarFacts = {
    changes: 3,
    conflicts: false,
    run: undefined,
    committing: [],
    refused: undefined,
    queued: undefined,
    outgoing: undefined,
    chipNotice: undefined,
    noUpstream: false,
};

const run: RunLine = { words: `Committing in root…`, others: 0, tip: undefined, lostContact: false, slow: true, stuck: false, stop: () => undefined };

describe(`barLine`, () => {
    it(`gives a followed run the line over everything else, so a commit is never said twice`, () => {
        expect(barLine({ ...rest, run, conflicts: true, committing: [`root`], refused: `no`, outgoing: `flow` })).toEqual({ kind: `run`, line: run });
    });

    it(`puts a conflict ahead of a refusal, a refusal ahead of a queued commit, that ahead of a push, a push ahead of the chip's note`, () => {
        expect(barLine({ ...rest, conflicts: true, refused: `no` })).toEqual({ kind: `conflicts` });
        expect(barLine({ ...rest, refused: `no`, outgoing: `flow` })).toEqual({ kind: `refused`, reason: `no` });
        expect(barLine({ ...rest, refused: `no`, queued: `waits` })).toEqual({ kind: `refused`, reason: `no` });
        expect(barLine({ ...rest, queued: `waits`, outgoing: `flow` })).toEqual({ kind: `queued`, words: `waits` });
        expect(barLine({ ...rest, outgoing: `flow`, chipNotice: `note` })).toEqual({ kind: `push` });
        expect(barLine({ ...rest, chipNotice: `note`, noUpstream: true })).toEqual({ kind: `chip`, notice: `note` });
        expect(barLine({ ...rest, noUpstream: true })).toEqual({ kind: `no-upstream` });
    });

    it(`says nothing about the box when there is nothing to commit`, () => {
        expect(barLine({ ...rest, changes: 0, conflicts: true, chipNotice: `note` })).toEqual({ kind: `rest` });
    });
});

// The one press's four faces. Pinned: a commit under way outranks the queue it came from (the press went back to a live
// "Commit" between the two), and "Committed" gives way the moment there is another commit to press for.
describe(`pressState`, () => {
    const idle = { running: false, queued: false, committed: false, pressable: false };

    it(`goes from the queue to the commit without passing through a press at rest`, () => {
        expect(pressState(idle)).toBe(`idle`);
        expect(pressState({ ...idle, queued: true })).toBe(`queued`);
        expect(pressState({ ...idle, queued: true, running: true })).toBe(`running`);
        expect(pressState({ ...idle, running: true })).toBe(`running`);
    });

    it(`says a finished commit until there is another to make`, () => {
        expect(pressState({ ...idle, committed: true })).toBe(`done`);
        expect(pressState({ ...idle, committed: true, pressable: true })).toBe(`idle`);
        expect(pressState({ ...idle, committed: true, queued: true })).toBe(`queued`);
    });
});
