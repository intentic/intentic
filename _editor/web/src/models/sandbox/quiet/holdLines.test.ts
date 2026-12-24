// What a restart that waits says it waits for. Instants are built on the runner's own calendar, since a moment is read off
// the reader's clock.
import { holdLine, waitLines } from "./holdLines";

const NOW = new Date(2026, 9, 4, 16, 30).getTime();
const ME = [`Ada Lovelace`, `ada@example.com`];

describe(`what it is waiting for, in words that read as consideration`, () => {
    it(`names the agents it will not interrupt`, () => {
        expect(holdLine({ kind: `agents`, names: [`LEDGERLY`] }, ME, NOW).text).toBe(`LEDGERLY is working`);
        expect(holdLine({ kind: `agents`, names: [`LEDGERLY`, `ORCHESTRATOR`] }, ME, NOW).text).toBe(`LEDGERLY and ORCHESTRATOR are working`);
        expect(holdLine({ kind: `agents`, names: [`LEDGERLY`, `ORCHESTRATOR`, `SCOUT`] }, ME, NOW).text).toBe(`LEDGERLY and 2 more are working`);
    });

    it(`says "you" for the reader at the editor, whichever way the daemon named them`, () => {
        expect(holdLine({ kind: `people`, names: [`Ada Lovelace`] }, ME, NOW).text).toBe(`You're using the editor`);
        expect(holdLine({ kind: `people`, names: [`ADA@example.com`, `Grace`] }, ME, NOW).text).toBe(`You and 1 more are using the editor`);
        expect(holdLine({ kind: `people`, names: [`Grace`] }, ME, NOW).text).toBe(`Grace is using the editor`);
        expect(holdLine({ kind: `people`, names: [`Grace`, `Linus`, `Ken`] }, ME, NOW).text).toBe(`Grace and 2 more are using the editor`);
    });

    it(`tells a moment on the reader's clock, and still says something true of a reason it does not know`, () => {
        const retry = new Date(2026, 9, 4, 18, 0).getTime();
        expect(holdLine({ kind: `retry`, until: retry }, ME, NOW).text).toBe(`Trying again at 18:00 today`);
        expect(holdLine({ kind: `schedule`, until: retry }, ME, NOW).text).toBe(`Something scheduled runs at 18:00 today`);
        expect(holdLine({ kind: `a-newer-reason` }, ME, NOW)).toEqual({ kind: `a-newer-reason`, icon: `clock`, text: `Something is still going on` });
    });
});

describe(`a restart asked to wait`, () => {
    it(`says every hold a daemon names, and the agents alone of one that names only them`, () => {
        const holds = [{ kind: `agents`, names: [`LEDGERLY`] }, { kind: `terminal` }];
        expect(waitLines({ waitingOn: [`LEDGERLY`], holds }, ME, NOW).map((line) => line.kind)).toEqual([`agents`, `terminal`]);
        expect(waitLines({ waitingOn: [`LEDGERLY`] }, ME, NOW).map((line) => line.text)).toEqual([`LEDGERLY is working`]);
        expect(waitLines({ waitingOn: [] }, ME, NOW)).toEqual([]);
    });
});
