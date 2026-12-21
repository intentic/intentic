import { type Choices, offered, progress, STEP_IDS, type StepFacts } from "../steps";

// Pins the getting-started checklist's order and rules: a step is done by the sandbox's own facts, never by a press;
// nothing is current until every fact is in; a passed-over step counts as settled; and the list is never offered once
// work has landed, so a long-standing owner never meets a beginner's list.

const facts = (overrides: Partial<StepFacts> = {}): StepFacts => ({ models: false, agent: false, land: false, work: false, ...overrides });
const NONE: Choices = { hidden: false, skipped: [] };

describe(`which step is next`, () => {
    it(`walks a plan to run on, a first agent, its work landed, then the reader's own project`, () => {
        expect(progress(facts(), NONE).current).toBe(`models`);
        expect(progress(facts({ models: true }), NONE).current).toBe(`agent`);
        expect(progress(facts({ models: true, agent: true }), NONE).current).toBe(`land`);
        expect(progress(facts({ models: true, agent: true, land: true }), NONE).current).toBe(`work`);
        expect(progress(facts({ models: true, agent: true, land: true, work: true }), NONE).current).toBeUndefined();
    });

    // It used to move a step the reader had read as third to first as a run went on.
    it(`keeps one order whatever is already done`, () => {
        for (const done of [facts(), facts({ work: true }), facts({ work: true, agent: true })]) {
            expect(progress(done, NONE).rows.map((row) => row.id)).toEqual([...STEP_IDS]);
        }
        expect(progress(facts({ work: true }), NONE).current).toBe(`models`);
    });

    it(`names nothing as next until every fact has been heard`, () => {
        const pending = progress(facts({ agent: undefined }), NONE);
        expect(pending.current).toBeUndefined();
        expect(pending.known).toBe(false);
        expect(pending.rows.map((row) => row.state)).not.toContain(`current`);
    });

    it(`moves past bringing a project in when the reader passed it over, and counts it as settled`, () => {
        const looped = facts({ models: true, agent: true, land: true });
        const scratch = progress(looped, { hidden: false, skipped: [`work`] });
        expect(scratch.current).toBeUndefined();
        expect(scratch.rows.at(-1)).toEqual({ id: `work`, state: `skipped` });
        expect(scratch.settled).toBe(4);
    });

    // A list put away on an older build may still name the model as passed over: nothing runs without one now.
    it(`never lets the model or the loop itself be passed over`, () => {
        const choices: Choices = { hidden: false, skipped: [`models`, `agent`, `land`] };
        expect(progress(facts(), choices).current).toBe(`models`);
        expect(progress(facts({ models: true }), choices).current).toBe(`agent`);
    });

    it(`calls a step done once the sandbox says so, even one passed over before`, () => {
        const done = progress(facts({ work: true }), { hidden: false, skipped: [`work`] });
        expect(done.rows.at(-1)).toEqual({ id: `work`, state: `done` });
        expect(done.settled).toBe(1);
        expect(done.total).toBe(4);
    });
});

describe(`who is offered the checklist`, () => {
    it(`is offered to a maintainer on a first run once every fact is in`, () => {
        expect(offered(facts(), NONE, true)).toBe(true);
        expect(offered(facts({ work: undefined }), NONE, true)).toBe(false);
    });

    it(`is never offered to someone who could not finish it`, () => {
        expect(offered(facts(), NONE, false)).toBe(false);
    });

    it(`stays away once put away, and once work has landed, whatever else is unticked`, () => {
        expect(offered(facts(), { hidden: true, skipped: [] }, true)).toBe(false);
        expect(offered(facts({ land: true }), NONE, true)).toBe(false);
    });

    it(`stays away from a sandbox past its first days, where work done in place never landed`, () => {
        expect(offered(facts({ work: true, agent: true, established: true }), NONE, true)).toBe(false);
    });
});
