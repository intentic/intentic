import { attentionOf, owedOf } from "./owed";
import type { Finding, FindingAgent } from "./wire";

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
    link: `https://us.posthog.com/project/1/error_tracking/e`,
    code: [],
    untrusted: {},
    actions: [`fix`],
    ...overrides,
});
const agent = (stance: FindingAgent[`stance`], ownerStep?: string): FindingAgent => ({ conversationId: `health-x`, attempt: 1, stance, label: stance, hint: ``, ownerStep });

describe(`what a finding owes the reader`, () => {
    test.each([
        [`a fix nobody is on`, {}, `unowned`],
        [`one whose agent gave up`, { agent: agent(`ended`) }, `handed-back`],
        [`one an agent works on`, { agent: agent(`working`) }, undefined],
        [`one whose agent waits on its allowance`, { agent: agent(`waiting`) }, undefined],
        [`an agent's question`, { agent: agent(`needs-you`) }, `answer`],
        [`a fix to review`, { agent: agent(`ready`) }, `review`],
        [`a fix that landed`, { agent: agent(`landed`) }, `landed`],
        [`the owner's step by PostHog's word`, { lane: `step` }, `step`],
        [`the owner's step by its agent's word`, { agent: agent(`ended`, `Add the URL in PostHog's settings.`) }, `step`],
        [`a decision`, { lane: `decide` }, undefined],
        [`setup advice`, { lane: `setup` }, undefined],
        [`a quiet alert`, { lane: `watch` }, undefined],
        [`one snoozed`, { snoozedUntil: NOW + 1 }, undefined],
        [`one whose snooze is over`, { snoozedUntil: NOW - 1 }, `unowned`],
    ] as const)(`%s`, (_what, overrides, owes) => {
        expect(owedOf(finding(overrides), NOW)).toBe(owes);
    });
});

describe(`the badge`, () => {
    test(`danger only for something critical nobody is on; the rest of what is owed is a warning or the resting tone`, () => {
        // The owner's project on 2026-11-26: a critical outdated SDK, two warnings to fix, one setting to change.
        const today = [
            finding({ source: `health`, severity: `critical` }),
            finding({ source: `health` }),
            finding({ source: `health` }),
            finding({ source: `health`, lane: `step` }),
            finding({ source: `alert`, lane: `watch`, severity: `info` }),
        ];
        expect(attentionOf(today, NOW)).toEqual({ owed: 4, handled: 0, tone: `danger` });
        expect(attentionOf([finding({ severity: `critical`, agent: agent(`working`) }), finding({ severity: `info` })], NOW)).toEqual({ owed: 1, handled: 1, tone: `info` });
        expect(attentionOf([finding({ severity: `info`, lane: `step` })], NOW).tone).toBe(`warning`);
        expect(attentionOf([], NOW)).toEqual({ owed: 0, handled: 0, tone: `info` });
    });
});
