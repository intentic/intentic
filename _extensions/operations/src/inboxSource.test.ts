import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "./i18n.js";
import { findingOf } from "./inboxSource.js";
import { manifest } from "./manifest.js";
import { owesReader } from "./owed.js";
import type { Problem, ProblemAgent } from "./wire.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const HOUR = 60 * 60_000;
const NOW = 1_000 * HOUR;

/* An open problem as the Inbox's row: whose move it is, and whether a press may put an agent on it. */

const problem = (rest: Partial<Problem> = {}): Problem => ({ id: `ops-1`, where: `platform`, from: `feed`, severity: `danger`, title: `Out of machines`, detail: `50 of 50.\nMore.`, since: 1, hidden: false, ...rest });
const agent = (rest: Partial<ProblemAgent>): ProblemAgent => ({ conversationId: `ops-1`, stance: `ended`, label: `Gave it back`, hint: ``, ...rest });

it(`is the reader's until an agent works on it, and again when it stops`, () => {
    expect(findingOf(problem(), NOW)).toMatchObject({ facet: `operations`, move: `you`, owes: `50 of 50.`, severity: `danger`, where: `platform`, fix: { role: `operations-fix`, loud: true } });
    expect(findingOf(problem({ agent: agent({ stance: `working` }) }), NOW)).toMatchObject({ move: `agent`, fix: undefined });
    expect(findingOf(problem({ agent: agent({ stance: `ended` }) }), NOW)).toMatchObject({ move: `you`, fix: { attempt: { continuable: true } } });
});

it(`says the step an agent left for the owner, and offers no other agent for it`, () => {
    expect(findingOf(problem({ agent: agent({ ownerStep: `Raise the limit.` }) }), NOW)).toMatchObject({ move: `you`, owes: `Raise the limit.`, agent: { stance: `needs-you` }, fix: undefined });
});

it(`names a check once when it is what the problem is called`, () => {
    expect(findingOf(problem({ where: `Status page`, title: `Status page` }), NOW).where).toBeUndefined();
});

it(`says what takes a problem away once its fix landed, asks nobody meanwhile, and hands it back a day later`, () => {
    const landed = (hoursAgo: number, from: Problem["from"] = `check`) => problem({ from, agent: agent({ stance: `landed`, landedAt: NOW - hoursAgo * HOUR }) });
    expect(findingOf(landed(2), NOW)).toMatchObject({ move: `others`, clearing: true, owes: `clears when the check passes`, severity: `info`, since: NOW - 2 * HOUR, agent: { stance: `landed` }, fix: undefined });
    expect(findingOf(landed(2, `feed`), NOW).owes).toBe(`clears when it is no longer reported`);
    expect(owesReader(landed(2), NOW)).toBe(false);
    expect(findingOf(landed(25), NOW)).toMatchObject({ move: `you`, clearing: undefined, owes: `50 of 50.`, severity: `danger`, agent: { stance: `ended`, label: `Still failing` }, fix: { role: `operations-fix` } });
});
