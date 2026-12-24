import { PROMPT_CACHE_1H_MS, PROMPT_CACHE_5M_MS, ttlFromCacheCreation, withCacheTtl } from "../prompt-cache.js";

type ContextFrame = Parameters<typeof withCacheTtl>[0];

// The one reading that is a measurement rather than a rule: the bucket a write went in under names the lifetime the
// harness asked for. A request that wrote nothing still read from an entry that exists, so it names none (5m here would
// cut an hour's cache short); a server tool inserts its own 5-minute write even in an hour-long session, so both filled
// is that hour.
test.each([
    [2000, 0, PROMPT_CACHE_1H_MS],
    [0, 2000, PROMPT_CACHE_5M_MS],
    [2000, 500, PROMPT_CACHE_1H_MS],
    [0, 0, undefined],
])("a request that wrote %p tokens for an hour and %p for five minutes names %p", (hour, five, ttl) => {
    expect(ttlFromCacheCreation({ ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: five })).toBe(ttl);
});

const AT = 1_700_000_000_000;
const frame = (over: Partial<ContextFrame> = {}): ContextFrame => ({ kind: "context_usage", tokens: 142_000, contextWindow: 200_000, ...over });

test.each<[string, ContextFrame, [provider: string, oauth: boolean, spawned?: boolean], ContextFrame]>([
    ["a Claude subscription holds an instant for the hour", frame({ cachedAt: AT }), ["claude", true], frame({ cachedAt: AT, cacheTtlMs: PROMPT_CACHE_1H_MS })],
    ["a Claude API key holds it for five minutes", frame({ cachedAt: AT }), ["claude", false], frame({ cachedAt: AT, cacheTtlMs: PROMPT_CACHE_5M_MS })],
    // Its CLI is told "5m" (harness-credentials.ts SPAWNED_CACHE_TTL_ENV).
    ["a spawned child's subscription holds it for five minutes", frame({ cachedAt: AT }), ["claude", true, true], frame({ cachedAt: AT, cacheTtlMs: PROMPT_CACHE_5M_MS })],
    ["a measured lifetime is never overwritten by the rule", frame({ cachedAt: AT, cacheTtlMs: PROMPT_CACHE_5M_MS }), ["claude", true], frame({ cachedAt: AT, cacheTtlMs: PROMPT_CACHE_5M_MS })],
    // The API is borrowed and the cache is somebody else's: half a pair would let a reader invent a lifetime for it.
    ["an instant nobody publishes a lifetime for is dropped", frame({ cachedAt: AT }), ["codex", true], frame()],
])("%s", (_, given, rule, finished) => {
    expect(withCacheTtl(given, ...rule)).toEqual(finished);
});
