import type { Finding } from "../../wire.js";
import { problemOf, startsUnasked } from "./problems.js";
import { fixBase } from "./snapshot.js";

/* Which findings an agent may start on without a press, and what the sandbox is told of one. How many start, and what a
   press on a finding with an attempt does, are the sandbox's own (its extensions/problems/ suites). */

const NOW = Date.UTC(2026, 11, 21, 12);
const HOUR = 60 * 60_000;

// An error PostHog saw an hour ago, nobody on it.
const finding = (over: Partial<Finding> = {}): Finding => ({
    id: `c:error:${over.sourceId ?? `e`}`,
    connection: `c`,
    source: `error`,
    sourceId: `e`,
    kind: `web`,
    lane: `fix`,
    severity: `warning`,
    title: `TypeError`,
    summary: ``,
    since: NOW - 30 * 24 * HOUR,
    lastSeen: NOW - HOUR,
    link: `https://us.posthog.com/project/1/error_tracking/e`,
    code: [],
    untrusted: {},
    actions: [`fix`, `resolve`, `snooze`],
    ...over,
});

describe(`which findings start an agent without a press`, () => {
    test.each([`error`, `alert`, `health`] as const)(`an %s a fix is owed on and nobody is on`, (source) => {
        expect(startsUnasked(finding({ source }), NOW)).toBe(true);
    });

    test.each([
        // Starting on an Inbox report claims it in PostHog, and nothing writes to PostHog by itself.
        [`an Inbox report`, { source: `report` }],
        [`the owner's step`, { lane: `step` }],
        [`a decision`, { lane: `decide` }],
        [`one snoozed`, { snoozedUntil: NOW + HOUR }],
        [`one the press is not on offer for`, { actions: [`snooze`] }],
        // An ended attempt hands the finding to the reader; an automation's wake is an agent too.
        [`one an agent was ever joined to`, { agent: { conversationId: `health-x`, attempt: 1, stance: `ended`, label: `ended`, hint: `` } }],
    ] satisfies [string, Partial<Finding>][])(`never %s`, (_what, overrides) => {
        expect(startsUnasked(finding(overrides), NOW)).toBe(false);
    });
});

test(`a finding is told to the sandbox under its derived conversation, always as carrying outside words`, () => {
    expect(problemOf(finding(), { project: `shop`, now: NOW })).toMatchObject({ id: fixBase(`c:error:e`), title: `Fix: TypeError`, outside: `PostHog`, url: `https://us.posthog.com/project/1/error_tracking/e` });
    // Flagged, it is this finding alone that starts nobody: the project's key is public, so what is behind it is anybody.
    expect(problemOf(finding(), { project: `shop`, now: NOW }).parameters).toMatchObject([{ name: `posthog.finding`, value: `c:error:e`, size: `one` }]);
    // Derived, never drawn, so agents already on findings when the attempts moved to the sandbox's service still join.
    expect(fixBase(`c:error:e`)).toMatch(/^health-[a-z0-9]{14}$/u);
});
