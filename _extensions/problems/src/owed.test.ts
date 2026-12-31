import { attentionOf, owedOf } from "./owed";
import type { Finding, FindingAgent } from "./wire";

const DAY = 24 * 60 * 60_000;
const NOW = 100 * DAY;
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
        [`a landed fix PostHog's daily check will see`, { source: `health`, agent: { ...agent(`landed`), landedAt: NOW - 7 * DAY } }, undefined],
        [`the same check, still raised once it had its time`, { source: `health`, agent: { ...agent(`landed`), landedAt: NOW - 9 * DAY } }, `handed-back`],
        [`an error seen again just after its fix landed`, { lastSeen: NOW, agent: { ...agent(`landed`), landedAt: NOW - DAY / 2 } }, `landed`],
        [`an error still seen days after its fix landed`, { lastSeen: NOW, agent: { ...agent(`landed`), landedAt: NOW - 3 * DAY } }, `handed-back`],
        [`the owner's step by PostHog's word`, { lane: `step` }, `step`],
        [`the owner's step by its agent's word`, { agent: agent(`ended`, `Add the URL in PostHog's settings.`) }, `step`],
        [`one its agent found already fixed`, { source: `health`, agent: { ...agent(`ended`), clears: { at: NOW - DAY, by: NOW + DAY } } }, undefined],
        [`the same, past the day it named`, { source: `health`, agent: { ...agent(`ended`), clears: { at: NOW - 3 * DAY, by: NOW - DAY } } }, `handed-back`],
        [`an error its agent found already fixed`, { agent: { ...agent(`ended`), clears: { at: NOW - DAY } } }, `landed`],
        [`a decision`, { lane: `decide` }, undefined],
        [`setup advice`, { lane: `setup` }, undefined],
        [`a quiet alert`, { lane: `watch` }, undefined],
        [`one snoozed`, { snoozedUntil: NOW + 1 }, undefined],
        [`one whose snooze is over`, { snoozedUntil: NOW - 1 }, `unowned`],
        [`a check that fails`, { source: `check` }, `unowned`],
        [`one hidden until it happens again`, { source: `feed`, hidden: true }, undefined],
        [`one left with a step the last time it went wrong`, { source: `check`, before: { conversationId: `ops-0`, step: `Press Run.`, at: NOW - DAY } }, `unowned`],
        [`a check's landed fix, for a day`, { source: `check`, agent: { ...agent(`landed`), landedAt: NOW - DAY / 2 } }, undefined],
        [`the same check, still failing after it`, { source: `check`, agent: { ...agent(`landed`), landedAt: NOW - 2 * DAY } }, `handed-back`],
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
        expect(attentionOf([finding({ source: `alert`, agent: { ...agent(`landed`), landedAt: NOW - 1 } })], NOW)).toEqual({ owed: 0, handled: 0, tone: `info` });
        expect(attentionOf([], NOW)).toEqual({ owed: 0, handled: 0, tone: `info` });
    });
});
