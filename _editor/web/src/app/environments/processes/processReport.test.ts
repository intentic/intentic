import { desktopProcessLink, processAsks, processesOf, type ProcessReport } from "./processReport";

const processesIn = (detail: unknown) => processesOf(new CustomEvent(`intentic-processes`, { detail }));

const setup: ProcessReport = {
    id: `sandbox-setup:sbx_7`,
    kind: `sandbox-setup`,
    state: `waiting`,
    origin: `app`,
    subject: `shop`,
    sandboxId: `sbx_7`,
    percent: 40,
    waitingFor: `consent`,
    needs: [{ id: `wsl`, label: `Windows Subsystem for Linux` }],
    actions: [`consent`, `stop`],
};

describe(`a process report crossing from the app`, () => {
    it(`reads back exactly what was sent, bare or wrapped`, () => {
        expect(processesIn([setup])).toEqual([setup]);
        expect(processesIn({ processes: [setup] })).toEqual([setup]);
        expect(JSON.parse(new URL(desktopProcessLink(setup)).searchParams.get(`report`) ?? ``)).toEqual(setup);
        expect(processesOf(new Event(`intentic-processes`))).toBeUndefined();
    });

    it(`keeps the reports it can read, the last one per id, and drops the rest`, () => {
        const later = { ...setup, state: `running` } as const;
        expect(processesIn([setup, { id: `nope`, kind: `sandbox-setup`, state: `running` }, { ...setup, kind: `mystery` }, later])).toEqual([later]);
        expect(processesIn(`not a list`)).toEqual([]);
    });

    it(`drops a field out of shape rather than the report`, () => {
        const odd = { ...setup, percent: 140, actions: [`consent`, `rm -rf`], needs: [{ id: `x` }, ...(setup.needs ?? [])], step: 7 };
        expect(processesIn([odd])).toEqual([{ ...setup, percent: 100, actions: [`consent`] }]);
    });
});

describe(`what a run asks of the reader`, () => {
    it(`asks on a failure, a question and a need, never while it only waits on this PC or the browser`, () => {
        expect(processAsks(setup)).toBe(true);
        expect(processAsks({ ...setup, state: `failed`, needs: [] })).toBe(true);
        expect(processAsks({ ...setup, waitingFor: `pcSetup`, needs: [] })).toBe(false);
        expect(processAsks({ ...setup, kind: `sign-in`, waitingFor: `browser`, needs: [] })).toBe(false);
        expect(processAsks({ ...setup, state: `running`, waitingFor: undefined, needs: [] })).toBe(false);
    });
});
