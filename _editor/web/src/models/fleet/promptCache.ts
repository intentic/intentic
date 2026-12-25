import { type CacheClock, type KeepWarm, keepWarmLeadMs, keepWarmRefreshes } from "@intentic/sandbox-contract/schemas/keep-warm";
import type { FreshPays } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { Tip } from "@intentic/ui";
import { formatClock, formatElapsed, formatTokens } from "@intentic/ui/format";
import { laneOf } from "../agent-status/agentStatus-lanes";
import { type AgentStanding, turnInFlight } from "../agent-status/agentStatus-standing";
import { t } from "@intentic/ui/i18n";

// Whether picking a conversation up is about to stop being cheap. The daemon publishes a deadline
// (AgentSummary.promptCache) only for providers whose cache lifetime it could ground in a measurement or a documented
// rule, so no deadline means nobody knows, never that the cache is cold.

// How much of a cache's life is left when it becomes worth mentioning. A fraction rather than a fixed lead: a minute is
// the whole of a five-minute entry and nothing of an hour's.
const COOLING_FRACTION = 0.2;

// Everything the reading takes: a standing to place the card by, plus the two facts the daemon measured.
export interface CacheStanding extends AgentStanding {
    readonly promptCache?: { readonly at: number; readonly ttlMs: number; readonly rollsAt?: number; readonly keepableUntil?: number };
    readonly contextTokens?: number;
    readonly keepWarm?: KeepWarm;
}

export interface CacheCooling {
    readonly text: string;
    readonly countdown: string;
    readonly hint: Tip;
    // Whether the warning's own window is more than half gone. The chip is drawn quietly until this turns true: the
    // whole point is a nudge, and something that arrives loud is an alarm about money nobody has spent yet.
    readonly near: boolean;
}

// The cards a mark can appear on at all: not mid-turn, whose own requests refresh the entry faster than any countdown
// could report it, and not one the user is finished with. Shared, so the clock gate and the chip cannot drift apart.
const markable = (agent: CacheStanding): boolean => !turnInFlight(agent) && laneOf(agent) !== `finished`;

// Whether a chip is still ahead for this card, which is what the card's clock has to be running for it to appear on the
// minute it should. Read like `limitClosed`, off the caller's own instant rather than the shared tick: the roster frame
// that ends a turn is what re-evaluates it, and that frame is exactly when a new deadline is set.
export const cacheWarm = (agent: CacheStanding, now: number = Date.now()): boolean =>
    agent.promptCache !== undefined && agent.promptCache.at + agent.promptCache.ttlMs > now && markable(agent);

// A hold still running, as opposed to one that ended or none at all.
export const keptWarm = (agent: CacheStanding): KeepWarm | undefined => (agent.keepWarm?.ended === undefined ? agent.keepWarm : undefined);

// Alive as the provider sees it, whatever lane the card sits in: the nudge is gated by lane, the cache is not.
export const cacheAlive = (agent: CacheStanding, now: number): boolean =>
    agent.promptCache !== undefined && agent.promptCache.at + agent.promptCache.ttlMs > now && !turnInFlight(agent);

// The longest a cache the sandbox keeps a clock for lives, for a card whose clock is gone (a sandbox restarted since its
// last turn): older than this it is cold whatever it was.
const LONGEST_CACHE_MS = 60 * 60_000;

/**
 * Whether a conversation's next message is cheaper in a fresh session of it than in the one it has (`freshPays`,
 * contract handoff.ts): a large one at once, a middling one only with its cache gone, since a warm one is re-read
 * cheaply. Never while a turn runs.
 */
export const freshPaysNow = (
    agent: (CacheStanding & { readonly freshPays?: FreshPays | undefined; readonly updatedAt: number }) | undefined,
    now: number,
): boolean => {
    if (agent?.freshPays === undefined || turnInFlight(agent)) {
        return false;
    }
    const cold = agent.promptCache === undefined ? now - agent.updatedAt > LONGEST_CACHE_MS : !cacheAlive(agent, now);
    return agent.freshPays === `now` || cold;
};

/** Whether a hold can be offered: a cache the daemon can keep, still alive, between turns, with somewhere left to reach. */
export const warmOffer = (agent: CacheStanding, now: number): boolean =>
    agent.promptCache?.keepableUntil !== undefined && agent.promptCache.keepableUntil > now && cacheAlive(agent, now);

export interface WarmChoice {
    readonly hours: number;
    readonly until: number;
    readonly refreshes: number;
    // Shortened below what was asked: the date changes first, or refreshing that long would cost more than it saves.
    readonly capped: boolean;
}

// Presets a press offers, each cut at what the daemon says can honestly be kept (its provider's prices, the date change,
// what a live hold already spent); two presets the cut makes equal collapse into the first.
export const warmChoices = (
    cache: CacheClock & { readonly keepableUntil?: number },
    now: number,
    hours: readonly number[] = [1, 2, 4, 8],
): WarmChoice[] => {
    const cap = cache.keepableUntil ?? now;
    const seen = new Set<number>();
    return hours.flatMap((count) => {
        const asked = now + count * 3_600_000;
        const until = Math.min(asked, cap);
        if (until <= now || seen.has(until)) {
            return [];
        }
        seen.add(until);
        return [{ hours: count, until, refreshes: keepWarmRefreshes(cache, until), capped: until < asked }];
    });
};

/** How many minutes apart a hold's refreshes run. */
export const refreshMinutes = (ttlMs: number): number => Math.round((ttlMs - keepWarmLeadMs(ttlMs)) / 60_000);

/** The refreshes a hold until `until` pays for, each at the instant the entry it renews would have gone cold: as many as `keepWarmRefreshes` counts. */
export const warmRefreshTimes = (cache: CacheClock, until: number): number[] =>
    Array.from(
        { length: keepWarmRefreshes(cache, until) },
        (_, index) => cache.at + cache.ttlMs + index * (cache.ttlMs - keepWarmLeadMs(cache.ttlMs)),
    );

/** Where an instant falls along the band drawn over the choices, 0 to 1: each choice sits over the middle of its own button, so hours are not to scale between them. */
export const warmBandAt = (choices: readonly WarmChoice[], now: number, at: number): number => {
    const last = choices.at(-1);
    if (last === undefined) {
        return 0;
    }
    const stops = [
        { at: now, share: 0 },
        ...choices.map((choice, index) => ({ at: choice.until, share: (index + 0.5) / choices.length })),
        // Past the last choice the band runs out over as long again.
        { at: last.until + (last.until - now), share: 1 },
    ];
    const next = stops.findIndex((stop) => stop.at >= at);
    const [from, to] = [stops[next - 1], stops[next]];
    if (to === undefined) {
        return 1;
    }
    return from === undefined ? 0 : from.share + ((at - from.at) / (to.at - from.at)) * (to.share - from.share);
};

export interface WarmMark {
    readonly icon: `sun` | `moon`;
    readonly text: string;
    // The instant alone, for a line with no room for the words; the icon says which end it is.
    readonly time: string;
    readonly hint: Tip;
    // A hold that ended for a reason worth reading; an elapsed one is not drawn at all.
    readonly cold: boolean;
}

/** The card's mark for a hold, on every lane since a hold spends allowance; undefined for none and for one that ran its course. */
export const warmMark = (agent: CacheStanding): WarmMark | undefined => {
    const hold = agent.keepWarm;
    if (hold === undefined) {
        return undefined;
    }
    if (hold.ended === undefined) {
        const time = formatClock(hold.until);
        return {
            icon: `sun`,
            text: t(`agents.promptCache.warmUntil`, { time }),
            time,
            hint: {
                title: t(`agents.promptCache.keptWarm`),
                tone: `success`,
                rows: [
                    { label: t(`agents.promptCache.until`), value: time },
                    { label: t(`agents.promptCache.refreshes`), value: hold.refreshes },
                    {
                        label: t(`agents.promptCache.lastReadLabel`),
                        value: hold.readTokens === undefined ? `` : t(`agents.promptCache.tokens`, { tokens: formatTokens(hold.readTokens) }),
                    },
                ],
            },
            cold: false,
        };
    }
    if (hold.ended.reason === `elapsed`) {
        return undefined;
    }
    const time = formatClock(hold.ended.at);
    return {
        icon: `moon`,
        text: t(`agents.promptCache.coldSince`, { time }),
        time,
        hint: {
            title: t(`agents.promptCache.cacheCold`),
            tone: `warning`,
            rows: [
                { label: t(`agents.promptCache.why`), value: t(`agents.promptCache.endedShort.${hold.ended.reason}`) },
                { label: t(`agents.promptCache.detail`), value: hold.ended.detail ?? `` },
            ],
        },
        cold: true,
    };
};

// Phrase and clock in the watch line's grammar, so the board has one shape for "this card is on a timer". Undefined for
// everything a person cannot act on: a cache nobody measured, one with time to spare, one already cold, and the cards
// `markable` rules out.
export const cacheCooling = (agent: CacheStanding, now: number): CacheCooling | undefined => {
    const cache = agent.promptCache;
    if (cache === undefined || !markable(agent)) {
        return undefined;
    }
    const deadline = cache.at + cache.ttlMs;
    const left = deadline - now;
    const window = cache.ttlMs * COOLING_FRACTION;
    if (left <= 0 || left > window) {
        return undefined;
    }
    const countdown = formatElapsed((deadline - now) / 1000);
    const near = left <= window / 2;
    return {
        text: t(`agents.promptCache.coolingShort`),
        countdown,
        near,
        // Named in tokens, never dollars: the rate depends on a model price list this app does not carry. An unmeasured
        // context leaves its row empty, and the card drops it.
        hint: {
            title: t(`agents.promptCache.cooling`),
            tone: near ? `warning` : `info`,
            rows: [
                { label: t(`agents.promptCache.coldIn`), value: countdown },
                {
                    label: t(`agents.promptCache.cached`),
                    value: agent.contextTokens === undefined ? `` : t(`agents.promptCache.tokens`, { tokens: formatTokens(agent.contextTokens) }),
                },
            ],
        },
    };
};
