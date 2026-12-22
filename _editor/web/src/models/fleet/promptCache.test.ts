import {
    cacheCooling,
    cacheWarm,
    type CacheStanding,
    freshPaysNow,
    warmBandAt,
    warmChoices,
    warmMark,
    warmOffer,
    warmRefreshTimes,
} from "./promptCache";

// No mocks: promptCache is a pure-function leaf over agentStatus, like the projections it sits beside.
const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const NOW = 1_700_000_000_000;
const MINUTE = 60 * 1_000;
const HOUR = 60 * MINUTE;

// Parked on a question with an hour's cache written five minutes ago: the case the mark exists for, and far enough from
// the deadline that every silence below is the rule under test rather than this default.
const agent = (over: Partial<CacheStanding> = {}): CacheStanding => ({
    status: `awaiting`,
    attention: { ...none, question: true },
    promptCache: { at: NOW - 5 * MINUTE, ttlMs: HOUR },
    contextTokens: 184_000,
    ...over,
});

// The window is a fraction of the entry's own life, not a fixed lead: a minute is the whole of a five-minute cache and
// nothing of an hour's, so one number cannot serve both.
describe("cacheCooling", () => {
    it("says nothing while the cache has time to spare", () => {
        expect(cacheCooling(agent(), NOW)).toBeUndefined();
        // 20 minutes left of an hour: still four fifths of nothing to do about it.
        expect(cacheCooling(agent({ promptCache: { at: NOW - 40 * MINUTE, ttlMs: HOUR } }), NOW)).toBeUndefined();
    });

    it("opens the window at a fifth left, at either lifetime", () => {
        // An hour's cache: 11 minutes left is inside the fifth, 13 is not.
        expect(cacheCooling(agent({ promptCache: { at: NOW - 49 * MINUTE, ttlMs: HOUR } }), NOW)?.countdown).toBe(`11m`);
        expect(cacheCooling(agent({ promptCache: { at: NOW - 47 * MINUTE, ttlMs: HOUR } }), NOW)).toBeUndefined();
        // Five minutes' cache: the same 11 minutes is long cold, and its own fifth is 45 seconds.
        expect(cacheCooling(agent({ promptCache: { at: NOW - 4 * MINUTE - 15_000, ttlMs: 5 * MINUTE } }), NOW)?.countdown).toBe(`45s`);
        expect(cacheCooling(agent({ promptCache: { at: NOW - 3 * MINUTE, ttlMs: 5 * MINUTE } }), NOW)).toBeUndefined();
    });

    // Quiet on arrival, louder as it closes: the chip is a nudge, and one that arrives loud is an alarm about money
    // nobody has spent.
    it("turns near only once its own window is half gone", () => {
        expect(cacheCooling(agent({ promptCache: { at: NOW - 50 * MINUTE, ttlMs: HOUR } }), NOW)?.near).toBe(false);
        expect(cacheCooling(agent({ promptCache: { at: NOW - 57 * MINUTE, ttlMs: HOUR } }), NOW)?.near).toBe(true);
    });

    // A cold cache is not a warning, it is a fact nobody can act on; marking it would leave every settled card wearing a
    // chip for ever.
    it("says nothing once the cache is cold", () => {
        expect(cacheCooling(agent({ promptCache: { at: NOW - HOUR, ttlMs: HOUR } }), NOW)).toBeUndefined();
    });

    // Absent is "nobody published a lifetime for this provider", which must not read as "expiring": a guessed deadline
    // is indistinguishable from a measured one on a card.
    it("says nothing when the daemon grounded no deadline", () => {
        expect(cacheCooling(agent({ promptCache: undefined }), NOW)).toBeUndefined();
    });

    // A running turn refreshes its own entry on every request, so its deadline is always moving away from the reader.
    it("says nothing while a turn is in flight", () => {
        expect(cacheCooling(agent({ status: `running`, attention: none, promptCache: { at: NOW - 55 * MINUTE, ttlMs: HOUR } }), NOW)).toBeUndefined();
    });

    // The user is done with a Finished card; what its follow-up would cost is not a reason to reopen it.
    it("says nothing for a conversation the user has finished with", () => {
        expect(cacheCooling(agent({ status: `landed`, attention: none, promptCache: { at: NOW - 55 * MINUTE, ttlMs: HOUR } }), NOW)).toBeUndefined();
    });

    // What the tooltip has to carry: the size is the whole argument for answering now, and its absence must not leave a
    // sentence with a hole in it.
    it("names the context it would re-send, and reads without it", () => {
        const cooling = cacheCooling(agent({ promptCache: { at: NOW - 55 * MINUTE, ttlMs: HOUR } }), NOW);
        expect(cooling?.hint.rows).toEqual([
            { label: `Cold in`, value: `5m` },
            { label: `Cached`, value: `184K tokens` },
        ]);
        // An unmeasured context leaves its row empty, which the tip card drops rather than drawing a hole.
        const unmeasured = cacheCooling(agent({ contextTokens: undefined, promptCache: { at: NOW - 55 * MINUTE, ttlMs: HOUR } }), NOW);
        expect(unmeasured?.hint.rows?.[1]?.value).toBe(``);
    });
});

// The card's clock gate: armed for the whole life of the entry, since the roster frame that ends a turn is the only
// thing that re-reads it, and the chip has to appear on a minute no frame announces.
describe("cacheWarm", () => {
    it("holds from the write to the deadline, and no longer", () => {
        expect(cacheWarm(agent(), NOW)).toBe(true);
        expect(cacheWarm(agent({ promptCache: { at: NOW - HOUR, ttlMs: HOUR } }), NOW)).toBe(false);
        expect(cacheWarm(agent({ promptCache: undefined }), NOW)).toBe(false);
    });

    // Matches the chip exactly: arming a clock for a card that can never draw one is a ticker with nothing to show.
    it("stays down for the cards the chip skips", () => {
        expect(cacheWarm(agent({ status: `running`, attention: none }), NOW)).toBe(false);
        expect(cacheWarm(agent({ status: `landed`, attention: none }), NOW)).toBe(false);
    });
});

// A press is only offered where the daemon said it can keep the conversation, and only while there is a cache to keep.
describe("freshPaysNow", () => {
    const card = (over: Partial<Parameters<typeof freshPaysNow>[0] & object> = {}) => ({
        ...agent({ status: `ready`, attention: none }),
        updatedAt: NOW - 5 * MINUTE,
        ...over,
    });
    const COLD = { at: NOW - 2 * HOUR, ttlMs: HOUR };

    it("holds at once for a large conversation, warm or cold", () => {
        expect(freshPaysNow(card({ freshPays: `now` }), NOW)).toBe(true);
        expect(freshPaysNow(card({ freshPays: `now`, promptCache: COLD }), NOW)).toBe(true);
    });

    it("holds for a middling one only once its cache is gone", () => {
        expect(freshPaysNow(card({ freshPays: `cold` }), NOW)).toBe(false);
        expect(freshPaysNow(card({ freshPays: `cold`, promptCache: COLD }), NOW)).toBe(true);
    });

    it("reads a cache nobody kept a clock for as cold only after the longest one lives", () => {
        expect(freshPaysNow(card({ freshPays: `cold`, promptCache: undefined }), NOW)).toBe(false);
        expect(freshPaysNow(card({ freshPays: `cold`, promptCache: undefined, updatedAt: NOW - 2 * HOUR }), NOW)).toBe(true);
    });

    it("never holds for a small one, an older sandbox's card, one mid-turn, or no card at all", () => {
        expect(freshPaysNow(card(), NOW)).toBe(false);
        expect(freshPaysNow(card({ freshPays: `now`, status: `running` }), NOW)).toBe(false);
        expect(freshPaysNow(undefined, NOW)).toBe(false);
    });
});

describe("warmOffer", () => {
    it("needs a keepable cache that is still alive, with somewhere left to reach", () => {
        const keepable = { at: NOW - 5 * MINUTE, ttlMs: HOUR, rollsAt: NOW + 10 * HOUR, keepableUntil: NOW + 8 * HOUR };
        expect(warmOffer(agent({ promptCache: keepable }), NOW)).toBe(true);
        expect(warmOffer(agent(), NOW)).toBe(false);
        expect(warmOffer(agent({ promptCache: { at: NOW - 5 * MINUTE, ttlMs: HOUR } }), NOW)).toBe(false);
        expect(warmOffer(agent({ promptCache: { ...keepable, at: NOW - HOUR } }), NOW)).toBe(false);
        expect(warmOffer(agent({ promptCache: { ...keepable, keepableUntil: NOW - MINUTE } }), NOW)).toBe(false);
        // A finished card is not nudged, but a person who asks may still keep it; a running one needs no help.
        expect(warmOffer(agent({ status: `landed`, attention: none, promptCache: keepable }), NOW)).toBe(true);
        expect(warmOffer(agent({ status: `running`, attention: none, promptCache: keepable }), NOW)).toBe(false);
    });
});

// The presets are priced before the press and cut where the daemon says it would cut them, so the button says what happens.
describe("warmChoices", () => {
    it("prices each preset in refreshes, and collapses the ones the horizon makes equal", () => {
        const cache = { at: NOW, ttlMs: HOUR, keepableUntil: NOW + HOUR + 9 * 50 * MINUTE };
        const choices = warmChoices(cache, NOW);
        expect(choices.map((choice) => [choice.hours, choice.refreshes, choice.capped])).toEqual([
            [1, 0, false],
            [2, 2, false],
            [4, 4, false],
            [8, 9, false],
        ]);
    });

    it("stops where the daemon's reach does, at midnight here, where the date in the prompt changes", () => {
        const cache = { at: NOW, ttlMs: HOUR, keepableUntil: NOW + 90 * MINUTE };
        const choices = warmChoices(cache, NOW);
        expect(choices.map((choice) => [choice.hours, choice.until, choice.capped])).toEqual([
            [1, NOW + HOUR, false],
            [2, NOW + 90 * MINUTE, true],
        ]);
    });
});

// The panel draws a hold as a band: a choice's end over its own button, and one ember per refresh the button is priced at.
describe("the warm band", () => {
    const cache = { at: NOW - 6 * MINUTE, ttlMs: HOUR, keepableUntil: NOW + 9 * HOUR };
    const choices = warmChoices(cache, NOW);

    it("lights as many embers under a choice as its button says it costs", () => {
        for (const choice of choices) {
            const times = warmRefreshTimes(cache, choice.until);
            expect(times).toHaveLength(choice.refreshes);
            expect(times.every((at) => at > NOW && at < choice.until)).toBe(true);
        }
        expect(warmRefreshTimes(cache, NOW + 30 * MINUTE)).toEqual([]);
    });

    it("stands each choice over the middle of its button, and everything else between them", () => {
        expect(choices.map((choice) => warmBandAt(choices, NOW, choice.until))).toEqual([0.125, 0.375, 0.625, 0.875]);
        expect(warmBandAt(choices, NOW, NOW + 3 * HOUR)).toBe(0.5);
        expect(warmBandAt(choices, NOW, NOW - MINUTE)).toBe(0);
        expect(warmBandAt(choices, NOW, NOW + 100 * HOUR)).toBe(1);
        expect(warmBandAt([], NOW, NOW + HOUR)).toBe(0);
    });
});

describe("warmMark", () => {
    it("says until when a running hold keeps the cache", () => {
        const mark = warmMark(agent({ keepWarm: { since: NOW, until: NOW + 4 * HOUR, refreshes: 2, readTokens: 250_000 } }));
        expect(mark?.icon).toBe(`sun`);
        expect(mark?.hint.rows).toContainEqual({ label: `Last read`, value: `250K tokens` });
    });

    it("says why a hold stopped early, and nothing for one that ran its course", () => {
        const stopped = warmMark(
            agent({ keepWarm: { since: NOW, until: NOW + HOUR, refreshes: 1, ended: { at: NOW, reason: `allowance`, detail: `88%` } } }),
        );
        expect(stopped?.cold).toBe(true);
        expect(stopped?.hint.rows).toEqual([
            { label: `Why`, value: `Account limit` },
            { label: `Detail`, value: `88%` },
        ]);
        expect(warmMark(agent({ keepWarm: { since: NOW, until: NOW + HOUR, refreshes: 1, ended: { at: NOW, reason: `elapsed` } } }))).toBeUndefined();
    });
});
