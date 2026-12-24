import { anAlert, anIssue, aPull, NOW } from "../item.testing.js";
import type { ForgeRepo } from "./daemon.js";
import { keptRead, transitionsOf, withBlocks } from "./round.js";
import { freshState, type State } from "./state.js";

/* What one repository's read makes of the kept state: what it lists, what is new for the listener, and what a person
   closed from here a moment ago. */

const repo: ForgeRepo = { repo: `intentic`, host: `github`, project: `intentic/intentic`, url: `https://github.com/intentic/intentic`, login: `radarsu` };
const read = (items: ReturnType<typeof anIssue>[]) => ({ ok: true as const, items, truncated: false });

describe(`transitionsOf`, () => {
    it(`only learns on a repository's first round, then hears what is new and checks that start failing once a head`, () => {
        const issue = anIssue();
        const failing = aPull({ lane: `checks`, pull: { ...aPull().pull!, checks: `failure` } });
        expect(transitionsOf([issue, failing], {}, {}, true)).toEqual([]);
        expect(transitionsOf([issue, failing], {}, {}, false).map(([item, transition]) => [item.id, transition])).toEqual([
            [issue.id, `issue_new`],
            [failing.id, `pull_new`],
        ]);
        const seen = { [issue.id]: 1, [failing.id]: 1 };
        expect(transitionsOf([issue, failing], seen, {}, false).map(([, transition]) => transition)).toEqual([`checks_failing`]);
        expect(transitionsOf([issue, failing], seen, { [failing.id]: failing.pull!.headSha }, false)).toEqual([]);
    });
});

describe(`withBlocks`, () => {
    const mallory = [{ name: `github.account`, value: `66`, what: `GitHub account`, shown: `mallory`, size: `one` as const }];

    it(`marks an item the sandbox keeps agents off, and takes the mark off once it does not`, async () => {
        const items = [anIssue({ parameters: mallory }), anIssue({ number: 73, blocked: `b0` })];
        const asked: unknown[] = [];
        const blocked = async (inputs: readonly unknown[]) => {
            asked.push(...inputs);
            return new Map([[0, { block: `b1`, kind: `spam` as const }]]);
        };
        expect((await withBlocks({ daemon: { blocked }, log: () => {} }, items)).map((item) => item.blocked)).toEqual([`b1`, undefined]);
        expect(asked).toEqual([mallory, undefined]);
    });

    it(`marks none when the sandbox would not say, since it asks again itself before any agent starts`, async () => {
        const said: string[] = [];
        const blocked = async () => {
            throw new Error(`offline`);
        };
        expect(await withBlocks({ daemon: { blocked }, log: (line) => said.push(line) }, [anIssue({ parameters: mallory })])).toEqual([anIssue({ parameters: mallory })]);
        expect(said).toEqual([expect.stringContaining(`offline`)]);
    });
});

describe(`keptRead`, () => {
    it(`keeps a repository's first read without a wake, then hands on what appeared`, () => {
        const first = keptRead(freshState(), repo, read([anIssue()]), NOW);
        expect(first.transitions).toEqual([]);
        expect(first.state.repos[`intentic`]).toMatchObject({ polledAt: NOW, login: `radarsu`, truncated: false });
        expect(Object.keys(first.state.seen)).toEqual([`intentic:issue:72`]);
        const second = keptRead(first.state, repo, read([anIssue(), anIssue({ number: 75 })]), NOW + 1);
        expect(second.transitions.map(([item, transition]) => [item.number, transition])).toEqual([[75, `issue_new`]]);
    });

    it(`keeps what a repository showed last when the forge would not answer, with why`, () => {
        const first = keptRead(freshState(), repo, read([anIssue()]), NOW).state;
        const failed = keptRead(first, repo, { ok: false, problem: `GitHub answered 502` }, NOW + 1).state;
        expect(failed.items[`intentic`]?.map((item) => item.number)).toEqual([72]);
        expect(failed.repos[`intentic`]).toMatchObject({ polledAt: NOW, problem: `GitHub answered 502` });
    });

    it(`reads an item a person just closed from here, still listed open, as the forge being behind; later, as reopened there`, () => {
        const closed: State = { ...freshState(), closed: { "intentic:issue:72": anIssue({ lane: `closed`, closedAt: NOW, actions: [`reopen`] }) } };
        const soon = keptRead(closed, repo, read([anIssue()]), NOW + 10_000).state;
        expect(soon.items[`intentic`]).toEqual([]);
        expect(Object.keys(soon.closed)).toEqual([`intentic:issue:72`]);
        const later = keptRead(closed, repo, read([anIssue()]), NOW + 5 * 60_000).state;
        expect(later.items[`intentic`]?.map((item) => item.number)).toEqual([72]);
        expect(later.closed).toEqual({});
    });

    it(`keeps the batches of the last alerts read through a round that did not ask, or was refused, saying why until a read goes through`, () => {
        const first = keptRead(freshState(), repo, { ...read([anIssue()]), alerts: [anAlert()] }, NOW).state;
        const ids = [`intentic:issue:72`, `intentic:code-scanning:1027`];
        expect(first.items[`intentic`]?.map((item) => item.id)).toEqual(ids);
        // A batch is the auto-started agent's, not an automation's: it never reaches the listener.
        expect(keptRead(first, repo, { ...read([anIssue()]), alerts: [anAlert(), anAlert({ kind: `malware`, number: 3 })] }, NOW + 1).transitions).toEqual([]);
        const refused = keptRead(first, repo, { ...read([anIssue()]), alertsProblem: `403` }, NOW + 1).state;
        expect(refused.items[`intentic`]?.map((item) => item.id)).toEqual(ids);
        const unasked = keptRead(refused, repo, read([anIssue()]), NOW + 2).state;
        expect(unasked.repos[`intentic`]?.alertsProblem).toBe(`403`);
        const settled = keptRead(unasked, repo, { ...read([anIssue()]), alerts: [] }, NOW + 3).state;
        expect(settled.repos[`intentic`]?.alertsProblem).toBeUndefined();
        expect(settled.items[`intentic`]?.map((item) => item.id)).toEqual([`intentic:issue:72`]);
    });

    it(`remembers the head a pull request's checks fail on, and forgets it once they pass`, () => {
        const failing = aPull({ lane: `checks`, pull: { ...aPull().pull!, checks: `failure` } });
        const state = keptRead(freshState(), repo, read([failing]), NOW).state;
        expect(state.failing).toEqual({ [failing.id]: failing.pull!.headSha });
        expect(keptRead(state, repo, read([aPull()]), NOW + 1).state.failing).toEqual({});
    });
});
