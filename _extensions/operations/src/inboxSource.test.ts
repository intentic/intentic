import { findingOf } from "./inboxSource.js";
import type { Problem, ProblemAgent } from "./wire.js";

/* An open problem as the Inbox's row: whose move it is, and whether a press may put an agent on it. */

const problem = (rest: Partial<Problem> = {}): Problem => ({ id: `ops-1`, where: `platform`, severity: `danger`, title: `Out of machines`, detail: `50 of 50.\nMore.`, since: 1, hidden: false, ...rest });
const agent = (rest: Partial<ProblemAgent>): ProblemAgent => ({ conversationId: `ops-1`, stance: `ended`, label: `Gave it back`, hint: ``, ...rest });

it(`is the reader's until an agent works on it, and again when it stops`, () => {
    expect(findingOf(problem())).toMatchObject({ facet: `operations`, move: `you`, owes: `50 of 50.`, severity: `danger`, where: `platform`, fix: { role: `operations-fix`, loud: true } });
    expect(findingOf(problem({ agent: agent({ stance: `working` }) }))).toMatchObject({ move: `agent`, fix: undefined });
    expect(findingOf(problem({ agent: agent({ stance: `ended` }) }))).toMatchObject({ move: `you`, fix: { attempt: { continuable: true } } });
});

it(`says the step an agent left for the owner, and offers no other agent for it`, () => {
    expect(findingOf(problem({ agent: agent({ ownerStep: `Raise the limit.` }) }))).toMatchObject({ move: `you`, owes: `Raise the limit.`, agent: { stance: `needs-you` }, fix: undefined });
});

it(`names a check once when it is what the problem is called`, () => {
    expect(findingOf(problem({ where: `Status page`, title: `Status page` })).where).toBeUndefined();
});
