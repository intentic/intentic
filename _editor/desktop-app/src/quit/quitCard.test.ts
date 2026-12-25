import { cardView, type QuitCardFacts } from "./quitCard";

// One card for every question a close or a quit asks. With no catalog registered every word reads as its key.

const QUIET: QuitCardFacts = { fromClose: false, unsaved: 0, agents: 0, terminals: 0, work: [], moving: false, sandboxes: `keep` };

// The answers offered, and whether "always do this" may keep one. The ×'s always may; a quit's not where it loses
// unsaved changes, ends a program in a terminal, or stops a move of the sandboxes.
it.each<[string, Partial<QuitCardFacts>, string[], boolean]>([
    [`the × with nothing under way`, { fromClose: true }, [`tray`, `now`], true],
    [`the × and the sandboxes`, { fromClose: true, sandboxes: `ask` }, [`tray`, `now, keep`, `now, stop`], true],
    [`a quit and the sandboxes`, { sandboxes: `ask` }, [`now, keep`, `now, stop`], false],
    [`work under way`, { work: [{ kind: `sync` }] }, [`wait`, `now`], true],
    [`the × with work under way`, { fromClose: true, work: [{ kind: `power` }] }, [`tray`, `wait`, `now`], true],
    [`a move of the sandboxes`, { moving: true, work: [{ kind: `setup` }] }, [`wait`, `now!`], false],
    [`terminals, never waited for`, { terminals: 2 }, [`back`, `now`], false],
    [`terminals beside an agent`, { terminals: 1, agents: 1 }, [`wait`, `now`], false],
    [`unsaved changes`, { unsaved: 1 }, [`back`, `now!`], false],
    [`the × with unsaved changes`, { fromClose: true, unsaved: 1 }, [`tray`, `now!`], true],
    [`unsaved changes and an agent`, { unsaved: 2, agents: 1 }, [`wait`, `now!`], false],
])(`answers %s`, (_, facts, answers, canRemember) => {
    const card = cardView({ ...QUIET, ...facts }, false);
    const offered = card.choices.map(({ answer, keepSandboxes, danger }) => `${answer}${danger === true ? `!` : ``}${keepSandboxes === undefined ? `` : keepSandboxes ? `, keep` : `, stop`}`);
    expect([offered, card.canRemember, card.asksSandboxes]).toEqual([answers, canRemember, facts.sandboxes === `ask`]);
});

it(`names everything under way, costliest first, and a setup moving sandboxes once, as the move`, () => {
    const tones = (facts: Partial<QuitCardFacts>) => cardView({ ...QUIET, ...facts }, false).facts.map((fact) => fact.tone);
    expect(tones({ unsaved: 2, agents: 1, work: [{ kind: `update` }, { kind: `setup` }] })).toEqual([`danger`, `warning`, `warning`, `neutral`]);
    expect(tones({ moving: true, work: [{ kind: `setup` }] })).toHaveLength(1);
});
