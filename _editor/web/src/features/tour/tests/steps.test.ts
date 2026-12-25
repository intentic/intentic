import { type Choices, offered, progress, type StepFacts } from "../steps";

// The getting-started list: nothing is next until every fact is in, only bringing a project in can be passed over, and
// a long-standing owner never meets a beginner's list.

const facts = (overrides: Partial<StepFacts> = {}): StepFacts => ({ models: false, agent: false, land: false, work: false, ...overrides });
const skipping = (...skipped: Choices[`skipped`][number][]): Choices => ({ hidden: false, skipped });

it.each<[string, StepFacts, Choices, ReturnType<typeof progress>[`current`]]>([
    [`the first step not done, whatever later one is`, facts({ work: true }), skipping(), `models`],
    [`nothing while a fact is unheard`, facts({ agent: undefined }), skipping(), undefined],
    [`nothing once the last one was passed over`, facts({ models: true, agent: true, land: true }), skipping(`work`), undefined],
    // A list put away on an older build may still name the model as passed over: nothing runs without one now.
    [`a step that cannot be passed over`, facts(), skipping(`models`, `agent`, `land`), `models`],
])(`names %s`, (_what, known, choices, current) => {
    expect(progress(known, choices).current).toBe(current);
});

it.each<[string, StepFacts, Choices, boolean, boolean]>([
    [`a maintainer on a first run`, facts(), skipping(), true, true],
    [`nobody while a fact is unheard`, facts({ work: undefined }), skipping(), true, false],
    [`nobody who could not finish it`, facts(), skipping(), false, false],
    [`nobody who put it away`, facts(), { hidden: true, skipped: [] }, true, false],
    [`nobody whose work has landed`, facts({ land: true }), skipping(), true, false],
    [`nobody past their first days`, facts({ agent: true, established: true }), skipping(), true, false],
])(`is offered to %s`, (_who, known, choices, canShip, shown) => {
    expect(offered(known, choices, canShip)).toBe(shown);
});
