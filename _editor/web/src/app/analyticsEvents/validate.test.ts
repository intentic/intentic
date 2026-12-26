import { endpointProvider, TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import { ANALYTICS_EVENTS } from "./eventRegistry";
import { BURST_LIMIT, BURST_WINDOW_MS, createBurstCap, validEvent } from "./validate";

// What `track` lets through: a registered name with exactly its schema's properties, and nothing that could carry a
// path, a branch or a sentence where a code belongs.

// SAFETY: a shape no call site could compile, which is exactly what the runtime check is for.
const wrong = (properties: Record<string, string | number>): never => properties as never;

beforeEach(() => {
    jest.spyOn(console, `warn`).mockImplementation(() => undefined);
});
afterEach(() => {
    jest.restoreAllMocks();
});

describe(`validEvent`, () => {
    // A slash is what tells an endpoint's id from a native provider's, and the plain code shape refuses one: every message
    // on the free trial was dropped from 2026-11-25 until the trial was named.
    it(`passes a registered event with the properties its schema names, an endpoint of the person's own without its name`, () => {
        expect(validEvent(`message_sent`, { agent: TRIAL_PROVIDER, queued: false })).toEqual({ agent: TRIAL_PROVIDER, queued: false });
        expect(validEvent(`turn_failed`, { code: `agent-domain-refused`, repeats: 2 })).toEqual({ code: `agent-domain-refused`, repeats: 2 });
        expect(validEvent(`turn_refused`, { via: `door`, agent: endpointProvider(`acme gateway`) })).toEqual({ via: `door`, agent: `endpoint` });
        expect(validEvent(`voice_wake_on`, undefined)).toEqual({});
        const signedUp = { method: `google`, $set_once: { signed_up_at: new Date(0).toISOString() } } as const;
        expect(validEvent(`signed_up`, signedUp)).toEqual(signedUp);
    });

    it.each<[string, Parameters<typeof validEvent>[1]]>([
        [`made_up_event`, {}],
        [`toString`, {}],
        [`message_sent`, wrong({ agent: `claude`, branch: `main` })],
        [`message_edited`, {}],
        [`sandbox_wake`, wrong({ source: `elsewhere`, outcome: `success` })],
        [`git_op_slow`, wrong({ op: `commit`, files: `3`, ms: 9000 })],
        // A code that reads as a path, a sentence or an over-long string.
        [`turn_failed`, { code: `src/secret/plan.ts`, repeats: 1 }],
        [`turn_failed`, { code: `could not reach the host`, repeats: 1 }],
        [`turn_failed`, { code: `x`.repeat(65), repeats: 1 }],
        [`message_sent`, { agent: `src/secret/plan.ts` }],
    ])(`drops %s with %j`, (name, properties) => {
        expect(validEvent(name, properties)).toBeUndefined();
    });

    it(`holds every registered schema to a closed object, so no event takes keys nobody listed`, () => {
        for (const [name, schema] of Object.entries(ANALYTICS_EVENTS)) {
            expect([name, schema.safeParse({ __unlisted: 1 }).success]).toEqual([name, false]);
        }
    });
});

it(`lets a burst of one event through a window, refuses the next, and frees up as the window moves on`, () => {
    let now = 0;
    const allow = createBurstCap(() => now);
    expect(Array.from({ length: BURST_LIMIT }, () => allow(`voice_phrase`)).every(Boolean)).toBe(true);
    expect(allow(`voice_phrase`)).toBe(false);
    // Another event's count is its own.
    expect(allow(`voice_failed`)).toBe(true);
    now = BURST_WINDOW_MS;
    expect(allow(`voice_phrase`)).toBe(true);
});
