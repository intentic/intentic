import { anAlert, anIssue, aPull, NOW, pullFacts } from "../item.testing.js";
import type { ForgeRepo } from "./daemon.js";
import { keptRead, withBlocks } from "./round.js";
import { freshState, type State } from "./state.js";

/* What one repository's read makes of the kept state: what it lists, what is new for the listener, and what a person
   closed from here a moment ago. */

const repo: ForgeRepo = {
    repo: `intentic`,
    host: `github`,
    project: `intentic/intentic`,
    url: `https://github.com/intentic/intentic`,
    login: `radarsu`,
};
type Read = Parameters<typeof keptRead>[2];
const read = (items: ReturnType<typeof anIssue>[], over: object = {}): Read => ({ ok: true, items, truncated: false, ...over });
const heard = ({ transitions }: ReturnType<typeof keptRead>) => transitions.map(([item, transition]) => [item.number, transition]);
const listed = (state: State) => state.items[`intentic`]?.map((item) => item.id);

test(`a repository's first round only learns; later ones hear what is new, and checks that start failing once a head`, () => {
    const failing = aPull({ lane: `checks`, pull: pullFacts({ checks: `failure` }) });
    const first = keptRead(freshState(), repo, read([anIssue(), aPull()]), NOW);
    expect(heard(first)).toEqual([]);
    const second = keptRead(first.state, repo, read([anIssue(), anIssue({ number: 75 }), failing]), NOW + 1);
    expect(heard(second)).toEqual([
        [75, `issue_new`],
        [71, `checks_failing`],
    ]);
    expect(heard(keptRead(second.state, repo, read([failing]), NOW + 2))).toEqual([]);
    const passed = keptRead(second.state, repo, read([aPull()]), NOW + 2).state;
    expect(heard(keptRead(passed, repo, read([failing]), NOW + 3))).toEqual([[71, `checks_failing`]]);
});

test(`a repository the forge would not answer keeps what it showed last, with why`, () => {
    const first = keptRead(freshState(), repo, read([anIssue()]), NOW).state;
    const failed = keptRead(first, repo, { ok: false, problem: `GitHub answered 502` }, NOW + 1).state;
    expect(listed(failed)).toEqual([`intentic:issue:72`]);
    expect(failed.repos[`intentic`]).toMatchObject({ polledAt: NOW, problem: `GitHub answered 502` });
});

test(`an item just closed from here and still listed open is the forge being behind; later, it was reopened there`, () => {
    const closed: State = { ...freshState(), closed: { "intentic:issue:72": anIssue({ lane: `closed`, closedAt: NOW, actions: [`reopen`] }) } };
    const soon = keptRead(closed, repo, read([anIssue()]), NOW + 10_000).state;
    expect([listed(soon), Object.keys(soon.closed)]).toEqual([[], [`intentic:issue:72`]]);
    const later = keptRead(closed, repo, read([anIssue()]), NOW + 5 * 60_000).state;
    expect([listed(later), later.closed]).toEqual([[`intentic:issue:72`], {}]);
});

test(`the last alerts read stand through a round that did not ask, or was refused, saying why until a read goes through`, () => {
    const both = [`intentic:issue:72`, `intentic:code-scanning:1027`];
    const first = keptRead(freshState(), repo, read([anIssue()], { alerts: [anAlert()], off: [`dependabot`] }), NOW).state;
    const refused = keptRead(first, repo, read([anIssue()], { alertsProblem: `403` }), NOW + 1).state;
    const unasked = keptRead(refused, repo, read([anIssue()]), NOW + 2).state;
    expect([listed(first), listed(refused), listed(unasked)]).toEqual([both, both, both]);
    expect(unasked.repos[`intentic`]).toMatchObject({ alertsProblem: `403`, off: [`dependabot`] });
    const settled = keptRead(unasked, repo, read([anIssue()], { alerts: [] }), NOW + 3).state;
    expect(settled.repos[`intentic`]?.alertsProblem).toBeUndefined();
    expect(settled.repos[`intentic`]?.off).toBeUndefined();
    expect(listed(settled)).toEqual([`intentic:issue:72`]);
});

// The sandbox compares each again itself before any agent starts, so an unmarked item is safe; a lost round is not.
test(`items are marked with the block the sandbox holds now, and with none when it would not say`, async () => {
    const items = [anIssue(), anIssue({ number: 73, blocked: `b0` })];
    const marks = async (blocked: Parameters<typeof withBlocks>[0][`daemon`][`blocked`]) =>
        (await withBlocks({ daemon: { blocked }, log: () => {} }, items)).map((item) => item.blocked);
    expect(await marks(async () => new Map([[0, { block: `b1`, kind: `spam` }]]))).toEqual([`b1`, undefined]);
    expect(await marks(() => Promise.reject(new Error(`offline`)))).toEqual([undefined, undefined]);
});
