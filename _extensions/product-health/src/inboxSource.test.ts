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

const bindTier = (tier: ReturnType<IntenticApi[`sandbox`][`tier`]>) =>
    bindHost(unstubbed<IntenticApi>(`host`, { sandbox: unstubbed<IntenticApi[`sandbox`]>(`sandbox`, { tier: () => tier }) }));

describe(`PostHog's findings`, () => {
    test(`something critical nobody is on is danger; with an agent on it, it is the agent's move and takes no second press`, () => {
        expect(findingOf(finding({ severity: `critical` }), NOW)).toMatchObject({ move: `you`, severity: `danger`, fix: { loud: true } });
        const working = findingOf(finding({ severity: `critical`, agent: agent(`working`) }), NOW);
        expect(working).toMatchObject({ move: `agent`, severity: `warning`, agent: { stance: `working` } });
        expect(working.fix).toBeUndefined();
    });

    test(`a step the agent named is the reader's move, said whole with why, and a maintainer can have an agent take it`, () => {
        const left = finding({ agent: { ...agent(`ended`, `Add the URL in PostHog's settings.`), why: `The domain is new.` } });
        bindTier(`maintainer`);
        expect(findingOf(left, NOW)).toMatchObject({
            move: `you`,
            owes: `Add the URL in PostHog's settings.`,
            outcome: { step: `Add the URL in PostHog's settings.`, why: `The domain is new.` },
            agent: { stance: `needs-you`, label: `Your step` },
            fix: { label: `Have agent do it`, role: `product-health-fix` },
        });
        bindTier(`writer`);
        expect(findingOf(left, NOW).fix).toBeUndefined();
    });

    // 2026-12-30: the third agent on an outdated SDK found it replaced two days before, and the row stayed the owner's move.
    test(`one its agent found already fixed waits for PostHog, by the day it named, and is the reader's again after it`, () => {
        const already = (by: number) => finding({ source: `health`, severity: `critical`, agent: { ...agent(`ended`), clears: { at: NOW - 1, by }, why: `The SDK was replaced before.` } });
        expect(findingOf(already(NOW + 1), NOW)).toMatchObject({ move: `others`, clearing: true, severity: `info`, agent: { stance: `waiting`, label: `Nothing to do` }, outcome: { why: `The SDK was replaced before.` }, fix: undefined });
        expect(findingOf(already(NOW), NOW)).toMatchObject({ move: `you`, clearing: undefined, severity: `danger`, agent: { stance: `ended`, label: `Still happening` } });
        bindTier(`maintainer`);
        const error = finding({ actions: [`fix`, `resolve`], agent: { ...agent(`ended`), clears: { at: NOW - 1 } } });
        expect(findingOf(error, NOW)).toMatchObject({ move: `you`, done: { label: `Mark fixed` } });
    });

    test(`an agent that came back with nothing says why, and the press carries on from it`, () => {
        expect(findingOf(finding({ agent: { ...agent(`ended`), why: `I could not reproduce it.` } }), NOW)).toMatchObject({ move: `you`, outcome: { why: `I could not reproduce it.` }, fix: { label: `Fix with agent`, attempt: { continuable: true } } });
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
