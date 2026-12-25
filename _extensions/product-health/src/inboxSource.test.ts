import { findingOf, findingsOf } from "./inboxSource.js";
import type { Finding, FindingAgent } from "./wire.js";

/* PostHog's findings as the Inbox's: whose move by the board's own rule (owed.ts), the tile's tone per row, and only
   what is a problem to act on now. */

const NOW = 1_000_000;
const finding = (overrides: Partial<Finding> = {}): Finding => ({
    id: `c:error:e`,
    connection: `c`,
    source: `error`,
    sourceId: `e`,
    kind: `web`,
    lane: `fix`,
    severity: `warning`,
    title: `TypeError`,
    summary: ``,
    since: NOW - 60_000,
    link: `https://us.posthog.com/project/1/error_tracking/e`,
    code: [],
    untrusted: {},
    actions: [`fix`],
    ...overrides,
});
const agent = (stance: FindingAgent[`stance`], ownerStep?: string): FindingAgent => ({ conversationId: `health-x`, attempt: 1, stance, label: stance, hint: ``, ownerStep });

describe(`PostHog's findings`, () => {
    test(`something critical nobody is on is danger; with an agent on it, it is the agent's move and takes no second press`, () => {
        expect(findingOf(finding({ severity: `critical` }), NOW)).toMatchObject({ move: `you`, severity: `danger`, fix: { loud: true } });
        const working = findingOf(finding({ severity: `critical`, agent: agent(`working`) }), NOW);
        expect(working).toMatchObject({ move: `agent`, severity: `warning`, agent: { stance: `working` } });
        expect(working.fix).toBeUndefined();
    });

    test(`a step the agent named is the reader's move, in its words, and reads as waiting on them`, () => {
        const step = findingOf(finding({ agent: agent(`ended`, `Add the URL in PostHog's settings.`) }), NOW);
        expect(step).toMatchObject({ move: `you`, owes: `Add the URL in PostHog's settings.`, agent: { stance: `needs-you` } });
        expect(step.fix).toBeUndefined();
    });

    test(`leaves out decisions, setup advice, quiet alerts and anything snoozed`, () => {
        const all = [
            finding({ id: `fix` }),
            finding({ id: `decide`, lane: `decide` }),
            finding({ id: `setup`, lane: `setup`, source: `setup` }),
            finding({ id: `watch`, lane: `watch`, source: `alert` }),
            finding({ id: `snoozed`, snoozedUntil: NOW + 1 }),
            finding({ id: `working`, agent: agent(`working`) }),
        ];
        expect(findingsOf(all, NOW).map((entry) => entry.id)).toEqual([`fix`, `working`]);
    });
});
