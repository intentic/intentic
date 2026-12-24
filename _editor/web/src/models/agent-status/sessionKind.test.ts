import { contextPressure, type SessionFacts, type SessionKindName, sessionKind } from "./sessionKind";
import { stackTitleOf } from "./extensionRuns";

// The most particular kind wins: a home, or an automation's run, stays that whoever it spawns.
it.each<[SessionKindName, Omit<SessionFacts, "id"> & { id?: string }]>([
    [`solo`, {}],
    [`child`, { startedBy: `agent:c1` }],
    [`orchestrator`, { startedBy: `agent:c1`, subagents: { running: 1, total: 1 } }],
    [`home`, { home: true, subagents: { running: 2, total: 2 } }],
    [`automation`, { origin: { automationId: `x`, provider: `schedule` }, subagents: { running: 0, total: 1 } }],
    [`extension`, { extension: { id: `acme.city-twin` }, subagents: { running: 1, total: 1 } }],
    [`review`, { fresh: { of: `c0`, kind: `review`, at: 1 }, startedBy: `agent:c0` }],
    [`fixer`, { id: `fix-intentic-h4r6ide` }],
])(`tells a %s session apart`, (kind, over) => {
    expect(sessionKind({ id: `c1`, ...over }).name).toBe(kind);
});

it(`colours a context window from 70%, full from 90%, and not one nobody measured`, () => {
    const at = (contextTokens: number) => contextPressure({ id: `c1`, contextTokens, contextWindow: 100 });
    expect([at(69), at(70), at(89), at(90), contextPressure({ id: `c1` })]).toEqual([undefined, `filling`, `filling`, `full`, undefined]);
});

// A stack's card goes by what its runs are runs of; a person's work and a spawned child keep their own titles.
it(`calls a stack by its automation, else its extension's job, else the extension`, () => {
    const jobLabel = (job: string): string | undefined => (job === `documentation-run` ? `Documentation runs` : undefined);
    const origin = { automationId: `x-grow`, provider: `watch` };
    const extension = { id: `intentic.documentation` };
    const cards: [Parameters<typeof stackTitleOf>[0], string | undefined][] = [
        [{ id: `a-x-grow-mj2rlal`, origin }, `x-grow`],
        // A schedule's run from before the daemon recorded an origin, read off its minted id.
        [{ id: `a-nightly-mj2rlal` }, `nightly`],
        [{ id: `d1`, extension: { ...extension, job: `documentation-run` } }, `Documentation runs`],
        [{ id: `d2`, extension: { ...extension, job: `gone` } }, `documentation`],
        [{ id: `calm-reef-1234` }, undefined],
        [{ id: `c2`, startedBy: `agent:a-x-grow-mj2rlal`, origin }, undefined],
    ];
    expect(cards.map(([card]) => stackTitleOf(card, jobLabel))).toEqual(cards.map(([, title]) => title));
});
