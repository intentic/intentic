import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Finding, FindingAgent } from "../wire.js";
import { type AutoDeps, createAutoFixer, startsUnasked } from "./auto.js";
import { fixBase } from "./snapshot.js";

/* Which findings the backend presses Fix for, and what one pass starts. */

const NOW = Date.UTC(2026, 11, 21, 12);
const HOUR = 60 * 60_000;
const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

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
const running = (id: string): AgentSummary => ({ id, status: `running`, provider: `claude`, harness: `native`, attention: { ...NO_ATTENTION }, updatedAt: 1 });

const ON_A_RUNG = [{ id: `product-health-fix`, enabled: true, on: `high` }];

const world = (findings: readonly Finding[], over: Partial<AutoDeps> = {}): { readonly deps: AutoDeps; readonly pressed: string[]; readonly logged: string[] } => {
    const pressed: string[] = [];
    const logged: string[] = [];
    return {
        pressed,
        logged,
        deps: {
            jobs: async () => ON_A_RUNG,
            findings: async () => findings,
            roster: async () => [],
            archivedIds: async () => [],
            fix: async (each) => {
                pressed.push(each.id);
                return { kind: `started`, conversationId: fixBase(each.id), attempt: 1 };
            },
            now: () => NOW,
            log: (message) => logged.push(message),
            ...over,
        },
    };
};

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

describe(`a pass`, () => {
    test(`presses for each finding that asks, the one PostHog saw last first`, async () => {
        const { deps, pressed, logged } = world([finding({ sourceId: `a`, lastSeen: NOW - 2 * HOUR }), finding({ sourceId: `b` }), finding({ sourceId: `r`, source: `report` })]);
        const begun = await createAutoFixer(deps).pass();
        expect(pressed).toEqual([`c:error:b`, `c:error:a`]);
        expect(begun.map((each) => each.id)).toEqual(pressed);
        expect(logged).toHaveLength(2);
    });

    // The owner's switch: the job taken off the model ladder waits for a press again.
    test(`does nothing while the job is on no rung, or its extension is off`, async () => {
        for (const jobs of [[{ id: `product-health-fix`, enabled: true }], [{ id: `product-health-fix`, enabled: false, on: `high` }], []]) {
            const { deps, pressed } = world([finding()], { jobs: async () => jobs });
            expect(await createAutoFixer(deps).pass()).toEqual([]);
            expect(pressed).toEqual([]);
        }
    });

    test(`leaves what the round just handed the listener, and what PostHog last saw more than three days ago`, async () => {
        const stale = finding({ sourceId: `old`, lastSeen: undefined, since: NOW - 10 * 24 * HOUR });
        const { deps, pressed } = world([finding({ sourceId: `a` }), finding({ sourceId: `b` }), stale]);
        await createAutoFixer(deps).pass(new Set([`c:error:b`]));
        expect(pressed).toEqual([`c:error:a`]);
    });

    test(`never starts on a finding an earlier attempt was filed away for, and only beside as many as may run at once`, async () => {
        const findings = [`a`, `b`, `c`, `d`].map((sourceId, index) => finding({ sourceId, lastSeen: NOW - (index + 1) * HOUR }));
        const { deps, pressed } = world(findings, {
            archivedIds: async () => [fixBase(`c:error:a`)],
            roster: async () => [running(fixBase(`c:error:x`)), running(fixBase(`c:error:y`))],
        });
        await createAutoFixer(deps).pass();
        expect(pressed).toEqual([`c:error:b`]);
    });

    test(`a press that finds an agent already there, or a start the sandbox refuses, is left and said`, async () => {
        const { deps, logged } = world([finding({ sourceId: `a`, lastSeen: NOW - 2 * HOUR }), finding({ sourceId: `b` })], {
            fix: async (each) => {
                if (each.sourceId === `b`) {
                    throw new Error(`no model can serve`);
                }
                return { kind: `busy`, conversationId: fixBase(each.id), reason: `An agent is already working on this.` };
            },
        });
        expect(await createAutoFixer(deps).pass()).toEqual([]);
        expect(logged).toEqual([`could not start an agent on c:error:b without a press: no model can serve`]);
    });
});
