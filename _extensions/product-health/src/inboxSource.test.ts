import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { extensionIdOf } from "@intentic/extension-manifest";
import { messages } from "./i18n.js";
import { findingOf, findingsOf } from "./inboxSource.js";
import { manifest } from "./manifest.js";
import type { Finding, FindingAgent } from "./wire.js";

await registerExtensionMessages(extensionIdOf(manifest), messages);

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
    test(`a fix nobody is on is the reader's move, loud unless merely informational`, () => {
        expect(findingOf(finding(), NOW)).toMatchObject({ facet: `posthog`, ref: `Error`, move: `you`, severity: `warning`, fix: { role: `product-health-fix`, loud: true } });
        expect(findingOf(finding({ severity: `info` }), NOW)).toMatchObject({ severity: `info`, fix: { loud: false } });
        // An error's line already says when it began, so the Inbox's does not say it again.
        expect(findingOf(finding(), NOW).since).toBeUndefined();
        expect(findingOf(finding({ source: `health` }), NOW).since).toBe(NOW - 60_000);
    });

    test(`something critical nobody is on is danger; an agent at work on it is the agent's move, with no second press`, () => {
        expect(findingOf(finding({ severity: `critical` }), NOW).severity).toBe(`danger`);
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

    test(`names a finding's connection only where more than one has findings`, () => {
        expect(findingsOf([finding()], NOW)[0]?.where).toBeUndefined();
        expect(findingsOf([finding(), finding({ id: `d:error:e`, connection: `d` })], NOW).map((entry) => entry.where)).toEqual([`c`, `d`]);
    });
});
