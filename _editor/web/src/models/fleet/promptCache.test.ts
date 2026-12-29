import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import {
    cacheCooling,
    cacheWarm,
    type CacheStanding,
    coldHold,
    freshPaysNow,
    warmBandAt,
    warmChoices,
    warmMark,
    warmOffer,
    warmRefreshTimes,
} from "./promptCache";

const NOW = 1_700_000_000_000;
const MINUTE = 60 * 1_000;
const HOUR = 60 * MINUTE;

// Parked on a question with an hour's cache written five minutes ago: the case the mark exists for, and far enough from
// the deadline that every silence below is the rule under test rather than this default.
const agent = (over: Partial<CacheStanding> = {}): CacheStanding => ({
    status: `awaiting`,
    attention: { ...NO_ATTENTION, question: true },
    promptCache: { at: NOW - 5 * MINUTE, ttlMs: HOUR },
    contextTokens: 184_000,
    ...over,
});

// `minutes` into a cache that lives `ttlMs`.
const cached = (minutes: number, ttlMs: number) => ({ promptCache: { at: NOW - minutes * MINUTE, ttlMs } });

// The window is a fraction of the entry's own life, not a fixed lead: a minute is the whole of a five-minute cache and
// nothing of an hour's. No deadline means nobody measured one, never that it is expiring.
it.each([
    [`time to spare`, cached(47, HOUR), undefined, undefined],
    [`the last fifth of an hour`, cached(49, HOUR), `11m`, false],
    [`the last tenth of an hour`, cached(57, HOUR), `3m`, true],
    [`more than a fifth of five minutes`, cached(3, 5 * MINUTE), undefined, undefined],
    [`the last fifth of five minutes`, cached(4.25, 5 * MINUTE), `45s`, false],
    [`a cache gone cold`, cached(60, HOUR), undefined, undefined],
    [`one the next message leaves behind`, { promptCache: { at: NOW - 55 * MINUTE, ttlMs: HOUR, left: true } }, undefined, undefined],
    [`no published deadline`, { promptCache: undefined }, undefined, undefined],
    [`a turn in flight, which refreshes its own entry`, { ...cached(55, HOUR), status: `running`, attention: NO_ATTENTION }, undefined, undefined],
    [`a finished card`, { ...cached(55, HOUR), status: `landed`, attention: NO_ATTENTION }, undefined, undefined],
] as const)("counts the cache down with %s", (_case, over, countdown, near) => {
    const cooling = cacheCooling(agent(over), NOW);
    expect([cooling?.countdown, cooling?.near]).toEqual([countdown, near]);
});

// The clock runs for the whole life of the entry, since the roster frame that ends a turn is the only thing that re-reads
// it, and for no card that can never draw the chip.
it.each([
    [`a warm cache`, {}, true],
    [`a cold one`, cached(60, HOUR), false],
    [`one the next message leaves behind`, { promptCache: { at: NOW - 5 * MINUTE, ttlMs: HOUR, left: true } }, false],
    [`a running turn`, { status: `running`, attention: NO_ATTENTION }, false],
    [`a finished card`, { status: `landed`, attention: NO_ATTENTION }, false],
] as const)("runs the card's clock for %s: %p", (_case, over, runs) => {
    expect(cacheWarm(agent(over), NOW)).toBe(runs);
});

// Whether the next message is cheaper in a fresh session: a large conversation at once, a middling one only once its cache
// is gone, which a card with no clock is taken for only after the longest one lives.
it.each([
    [`a large one, warm`, { freshPays: `now` }, true],
    [`a middling one, warm`, { freshPays: `cold` }, false],
    [`a middling one, cold`, { freshPays: `cold`, ...cached(120, HOUR) }, true],
    [`a middling one, moved to another account while warm`, { freshPays: `cold`, promptCache: { at: NOW - 5 * MINUTE, ttlMs: HOUR, left: true } }, true],
    [`a middling one with no clock, lately quiet`, { freshPays: `cold`, promptCache: undefined }, false],
    [`a middling one with no clock, long quiet`, { freshPays: `cold`, promptCache: undefined, updatedAt: NOW - 2 * HOUR }, true],
    [`a small one`, {}, false],
    [`a large one mid-turn`, { freshPays: `now`, status: `running` }, false],
] as const)("says a fresh session pays for %s: %p", (_case, over, pays) => {
    expect(freshPaysNow({ ...agent({ status: `ready`, attention: NO_ATTENTION }), updatedAt: NOW - 5 * MINUTE, ...over }, NOW)).toBe(pays);
});

// A finished card is not nudged, but a person who asks may still keep it.
const keepable = { at: NOW - 5 * MINUTE, ttlMs: HOUR, keepableUntil: NOW + 8 * HOUR };
it.each([
    [`a live, keepable cache`, { promptCache: keepable }, true],
    [`a finished card's`, { status: `landed`, attention: NO_ATTENTION, promptCache: keepable }, true],
    [`a provider that cannot keep one`, {}, false],
    [`a cold one`, { promptCache: { ...keepable, at: NOW - HOUR } }, false],
    [`one the next message leaves behind`, { promptCache: { ...keepable, left: true } }, false],
    [`one past its reach`, { promptCache: { ...keepable, keepableUntil: NOW - MINUTE } }, false],
    [`a running turn's`, { status: `running`, attention: NO_ATTENTION, promptCache: keepable }, false],
] as const)("offers to keep %s: %p", (_case, over, offered) => {
    expect(warmOffer(agent(over), NOW)).toBe(offered);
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

    it("stops where the daemon's reach does", () => {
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

it("marks a running hold and one that stopped early, and nothing for one that ran its course", () => {
    const hold = { since: NOW - 4 * HOUR, until: NOW + HOUR, refreshes: 1 };
    const icon = (keepWarm: CacheStanding["keepWarm"]) => warmMark(agent({ keepWarm, ...cached(120, HOUR) }), NOW)?.icon;
    expect(icon(hold)).toBe(`sun`);
    expect(icon({ ...hold, ended: { at: NOW - 70 * MINUTE, reason: `allowance`, detail: `88%` } })).toBe(`moon`);
    expect(icon({ ...hold, ended: { at: NOW - 70 * MINUTE, reason: `elapsed` } })).toBeUndefined();
});

// A refresh is due ten minutes before the entry expires, so a hold the limit stops leaves a cache that still answers.
it.each([
    [`the limit stopped it, the cache still answers`, `allowance`, 55, undefined],
    [`the limit stopped it, the cache has run out since`, `allowance`, 65, NOW - 5 * MINUTE],
    [`a refresh failed, the cache has run out since`, `failed`, 65, NOW - 5 * MINUTE],
    [`the prompt changed, whatever is left of the cache`, `changed`, 55, NOW - 3 * MINUTE],
] as const)("says since when the cache is cold: %s", (_case, reason, minutes, since) => {
    const ended = { at: reason === `changed` ? NOW - 3 * MINUTE : NOW - (minutes - 50) * MINUTE, reason };
    const held = agent({ keepWarm: { since: NOW - 4 * HOUR, until: NOW + HOUR, refreshes: 1, ended }, ...cached(minutes, HOUR) });
    expect(coldHold(held, NOW)?.at).toBe(since);
    // A finished card draws no countdown, yet its clock runs until the mark is due.
    expect(cacheWarm({ ...held, status: `landed`, attention: NO_ATTENTION }, NOW)).toBe(minutes < 60);
});
