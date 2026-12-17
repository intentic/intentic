import { contextPressure, sessionKind, sessionModule } from "./sessionKind";
import { stackTitleOf } from "./extensionRuns";

describe(`sessionKind`, () => {
    it(`draws the everyday single agent as a dot, and a child too, since it stands under its parent`, () => {
        expect(sessionKind({ id: `calm-reef-1234` })).toMatchObject({ name: `solo`, icon: undefined });
        expect(sessionKind(undefined)).toMatchObject({ name: `solo`, icon: undefined });
        expect(sessionKind({ id: `c2`, startedBy: `agent:calm-reef-1234` })).toMatchObject({ name: `child`, icon: undefined });
    });

    it(`gives every rarer kind a glyph of its own`, () => {
        expect(sessionKind({ id: `home-abc`, home: true }).icon).toBe(`home`);
        expect(sessionKind({ id: `c1`, subagents: { running: 0, total: 3 } }).icon).toBe(`subagents`);
        expect(sessionKind({ id: `c1`, fresh: { of: `c0`, kind: `review`, at: 1 } }).icon).toBe(`eye`);
        expect(sessionKind({ id: `c1`, fresh: { of: `c0`, kind: `test`, at: 1 } }).icon).toBe(`flask`);
        expect(sessionKind({ id: `c1`, forkedFrom: { conversationId: `c0`, index: 2, files: `then` } }).icon).toBe(`fork`);
        expect(sessionKind({ id: `fix-intentic-h4r6ide` }).name).toBe(`fixer`);
    });

    it(`draws an automation by where it came from: a schedule's clock, a webhook's bolt`, () => {
        expect(sessionKind({ id: `a-x-1`, origin: { automationId: `x-follow`, provider: `schedule` } })).toMatchObject({ name: `automation`, icon: `clock` });
        expect(sessionKind({ id: `a-hook-1`, origin: { automationId: `deploy`, provider: `webhook` } }).icon).toBe(`bolt`);
    });

    it(`draws an extension's run with the extensions glyph, named as the Extensions tab names it`, () => {
        const kind = sessionKind({ id: `scan-0089`, extension: { id: `acme.city-twin`, job: `signs` }, subagents: { running: 1, total: 1 } });
        expect(kind).toMatchObject({ name: `extension`, icon: `extensions` });
        expect(kind.label).toContain(`city-twin`);
    });

    it(`names the most particular kind: a home or an automation's run stays that whoever it spawns`, () => {
        expect(sessionKind({ id: `home-abc`, home: true, subagents: { running: 2, total: 2 } }).name).toBe(`home`);
        expect(sessionKind({ id: `a-x-1`, origin: { automationId: `x`, provider: `schedule` }, subagents: { running: 0, total: 1 } }).name).toBe(
            `automation`,
        );
        expect(sessionKind({ id: `c2`, startedBy: `agent:c1`, subagents: { running: 1, total: 1 } }).name).toBe(`orchestrator`);
    });
});

describe(`sessionModule`, () => {
    it(`names the most-changed package`, () => {
        expect(sessionModule({ id: `c1`, modules: [`@intentic/web`, `@intentic/ui`] })).toEqual({ name: `@intentic/web` });
    });

    it(`is nothing for a session that has changed nothing`, () => {
        expect(sessionModule({ id: `c1` })).toBeUndefined();
        expect(sessionModule(undefined)).toBeUndefined();
    });
});

describe(`contextPressure`, () => {
    const at = (contextTokens: number) => contextPressure({ id: `c1`, contextTokens, contextWindow: 100 });

    it(`says nothing while the window has room, or when nobody measured it`, () => {
        expect([at(0), at(69), contextPressure({ id: `c1` }), contextPressure(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
    });

    it(`fills from 70% and is full from 90%`, () => {
        expect([at(70), at(89), at(90), at(100)]).toEqual([`filling`, `filling`, `full`, `full`]);
    });
});

describe(`stackTitleOf`, () => {
    const jobs = new Map([[`documentation-run`, `Documentation runs`]]);
    const jobLabel = (job: string): string | undefined => jobs.get(job);

    it(`calls an automation's run by its automation, whatever the naming pass called the run`, () => {
        expect(stackTitleOf({ id: `a-x-grow-mj2rlal`, origin: { automationId: `x-grow`, provider: `watch` } }, jobLabel)).toBe(`x-grow`);
        // A schedule's run from before the daemon recorded an origin, read off its minted id.
        expect(stackTitleOf({ id: `a-nightly-mj2rlal` }, jobLabel)).toBe(`nightly`);
    });

    it(`calls an extension's run by its job as the Jobs page names it, else by the extension`, () => {
        expect(stackTitleOf({ id: `d1`, extension: { id: `intentic.documentation`, job: `documentation-run` } }, jobLabel)).toBe(`Documentation runs`);
        expect(stackTitleOf({ id: `d2`, extension: { id: `intentic.documentation`, job: `gone` } }, jobLabel)).toBe(`documentation`);
        expect(stackTitleOf({ id: `d3`, extension: { id: `intentic.documentation` } }, jobLabel)).toBe(`documentation`);
    });

    it(`leaves a person's work and a spawned child with their own titles`, () => {
        expect(stackTitleOf({ id: `calm-reef-1234` }, jobLabel)).toBeUndefined();
        expect(stackTitleOf({ id: `c2`, startedBy: `agent:a-x-grow-mj2rlal`, origin: { automationId: `x-grow`, provider: `watch` } }, jobLabel)).toBeUndefined();
    });
});
