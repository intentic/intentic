import type { IntenticApi } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { unstubbed } from "@intentic/testing";
import { bindHost } from "./host.js";
import { messages } from "./i18n.js";
import { findingOf, findingsOf } from "./inboxSource.js";
import { manifest } from "./manifest.js";
import type { Finding, FindingAgent } from "./wire.js";

/* PostHog's findings as the Inbox's: whose move by the board's own rule (owed.ts), the tile's tone per row, and only
   what is a problem to act on now. */

await registerExtensionMessages(extensionIdOf(manifest), messages);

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

    test(`a landed fix PostHog sees for itself says when it clears; one it never closes gets the press that does, for a maintainer`, () => {
        const landed = { ...agent(`landed`), landedAt: NOW - 1 };
        const bindTier = (tier: ReturnType<IntenticApi[`sandbox`][`tier`]>) =>
            bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, { tier: () => tier }) }));
        bindTier(`maintainer`);
        expect(findingOf(finding({ source: `health`, agent: landed }), NOW)).toMatchObject({
            move: `others`,
            clearing: true,
            owes: `clears within a week of going live`,
            since: NOW - 1,
            fix: undefined,
            done: undefined,
        });
        const error = finding({ agent: landed, actions: [`fix`, `resolve`] });
        expect(findingOf(error, NOW)).toMatchObject({ move: `you`, owes: `mark it fixed once it is live`, done: { label: `Mark fixed` }, fix: undefined });
        bindTier(`writer`);
        expect(findingOf(error, NOW).done).toBeUndefined();
    });
});
