import type { Finding, FindingAgent } from "../wire.js";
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
const agent = (stance: FindingAgent[`stance`], ownerStep?: string): FindingAgent => ({ conversationId: `health-x`, attempt: 1, stance, label: stance, hint: ``, ownerStep });

describe(`which findings start an agent without a press`, () => {
    test(`an error, a firing alert and a failed health check a fix is owed on and nobody is on`, () => {
        expect(startsUnasked(finding(), NOW)).toBe(true);
        expect(startsUnasked(finding({ source: `alert` }), NOW)).toBe(true);
        expect(startsUnasked(finding({ source: `health` }), NOW)).toBe(true);
    });

    // Starting on an Inbox report claims it in PostHog, and nothing writes to PostHog by itself.
    test(`never an Inbox report`, () => {
        expect(startsUnasked(finding({ source: `report` }), NOW)).toBe(false);
    });

    test(`nothing a fix is not owed on: the owner's step, a decision, advice, a quiet alert, anything snoozed`, () => {
        for (const lane of [`step`, `decide`, `setup`, `watch`] as const) {
            expect(startsUnasked(finding({ lane }), NOW)).toBe(false);
        }
        expect(startsUnasked(finding({ snoozedUntil: NOW + HOUR }), NOW)).toBe(false);
        expect(startsUnasked(finding({ actions: [`snooze`] }), NOW)).toBe(false);
    });

    // An ended attempt hands the finding to the reader; an automation's wake is an agent too.
    test(`no finding an agent was ever joined to, whatever became of it`, () => {
        for (const stance of [`working`, `needs-you`, `ready`, `landed`, `waiting`, `ended`] as const) {
            expect(startsUnasked(finding({ agent: agent(stance) }), NOW)).toBe(false);
        }
    });
});

test(`a finding is told to the sandbox under its derived conversation, always as carrying outside words`, () => {
    expect(problemOf(finding(), { project: `shop`, now: NOW })).toMatchObject({ id: fixBase(`c:error:e`), title: `Fix: TypeError`, outside: `PostHog`, url: `https://us.posthog.com/project/1/error_tracking/e` });
    // Flagged, it is this finding alone that starts nobody: the project's key is public, so what is behind it is anybody.
    expect(problemOf(finding(), { project: `shop`, now: NOW }).parameters).toMatchObject([{ name: `posthog.finding`, value: `c:error:e`, size: `one` }]);
    // Derived, never drawn, so agents already on findings when the attempts moved to the sandbox's service still join.
    expect(fixBase(`c:error:e`)).toMatch(/^health-[a-z0-9]{14}$/u);
});
