import { opt } from "../../../../opt.js";
import type { TurnInput } from "../../../../seams/turn-starter.js";
import { parseSession } from "../../../providers/claude/claude-session-copy.js";
import { coldTrimEligible, sessionBasis, trimDelivery } from "../cold-trim.js";
import { PROMPT_CACHE_1H_MS, PROMPT_CACHE_5M_MS } from "../prompt-cache.js";

const turn: TurnInput = { prompt: "continue", agent: "claude", harness: "native", conversationId: "c", sessionId: "s" };
const clock = { at: 1000, ttlMs: 300_000 };
// Past the entry's lifetime and the 30-second margin kept past it.
const COLD_AT = 331_001;

interface Asked {
    readonly over?: Partial<TurnInput>;
    readonly now?: number;
    readonly tokens?: number | undefined;
    readonly cache?: typeof clock | undefined;
    readonly held?: boolean;
    readonly left?: boolean;
}

// Trimming rewrites the session a person carries on in, so only a cache known to be gone, on a turn that would pay to
// write a large context again, is worth it.
test.each<[boolean, string, Asked]>([
    [true, "a large context whose cache went cold", {}],
    [false, "a cache expired inside the safety margin", { now: COLD_AT - 1 }],
    [false, "a cache still warm", { now: 200_000 }],
    [false, "a cache with no clock", { cache: undefined }],
    [false, "a cache whose lifetime reads as nothing", { cache: { ...clock, ttlMs: Number.NaN } }],
    [false, "a cache whose instant reads as nothing", { cache: { ...clock, at: Number.NaN } }],
    [false, "a context at the floor", { tokens: 100_000 }],
    [false, "a context of unknown size", { tokens: undefined }],
    [true, "a warm cache the turn leaves behind", { now: 200_000, left: true }],
    [false, "a small context, wherever it goes", { tokens: 100_000, left: true }],
    [true, "a Claude Code session another endpoint serves", { over: { agent: "endpoint/proxy" } }],
    [false, "a session of another runtime", { over: { agent: "codex" } }],
    [true, "a message the door refused and sent again", { over: { resume: "door" } }],
    [false, "a turn with no session", { over: { sessionId: undefined } }],
    [false, "a fork", { over: { forkOf: { conversationId: "parent", keep: 1, files: "now" } } }],
    [false, "a rewind", { over: { resumeAt: "cut" } }],
    [false, "a turn already going trimmed", { over: { resume: "trimmed" } }],
    [false, "a conversation with a turn held", { held: true }],
])("trims (%p) %s", (trims, _, asked) => {
    const { over, now, tokens, cache, held, left } = { now: COLD_AT, tokens: 100_001, cache: clock, held: false, left: false, ...asked };
    expect(coldTrimEligible({ ...turn, ...over }, { promptCache: cache, contextTokens: tokens }, held, now, left)).toBe(trims);
});

test("delivery counts cleared results only when the runtime resumes the cold copy", () => {
    const trim = { turn, cold: true, event: { mode: "trim" as const, cleared: 12 }, stamps: { coldTrimArm: true, coldTrimmed: 12 } };
    expect(trimDelivery(trim, "s")).toEqual(trim);
    expect(trimDelivery(trim, undefined)).toEqual({ turn, stamps: { coldTrimArm: true }, event: { mode: "trim", fellBack: true } });
    const held = { ...trim, cold: false };
    expect(trimDelivery(held, undefined)).toEqual(held);
});

// A main chain as the CLI files it, a request each: when it ran, and what it wrote under which lifetime.
const chain = (...requests: { readonly at?: string; readonly m5?: number; readonly h1?: number }[]) =>
    parseSession(
        requests
            .map(({ at, m5 = 0, h1 = 0 }, index) => ({
                type: "assistant",
                uuid: `r${index}`,
                parentUuid: index === 0 ? null : `r${index - 1}`,
                ...opt("timestamp", at),
                message: {
                    content: [{ type: "text", text: "ok" }],
                    usage: {
                        input_tokens: 2,
                        cache_read_input_tokens: 120_000,
                        cache_creation_input_tokens: m5 + h1,
                        output_tokens: 10,
                        cache_creation: { ephemeral_5m_input_tokens: m5, ephemeral_1h_input_tokens: h1 },
                    },
                },
            }))
            .map((line) => JSON.stringify(line))
            .join("\n"),
    );
const TEN = "2026-11-01T10:00:00.000Z";
const LATER = "2026-11-01T10:02:00.000Z";

test("a session file gives back the clock and context a restart wiped, under the longer lifetime where it names none", () => {
    const basisAt = (at: string, ttlMs: number) => ({ promptCache: { at: Date.parse(at), ttlMs }, contextTokens: 120_002 });
    expect(sessionBasis(chain({ at: TEN, m5: 500 }, { at: LATER }))).toEqual(basisAt(LATER, PROMPT_CACHE_5M_MS));
    expect(sessionBasis(chain({ at: TEN }))).toEqual(basisAt(TEN, PROMPT_CACHE_1H_MS));
    // An unstamped request names no clock.
    expect(sessionBasis(chain({ at: TEN, m5: 1 }, {}))).toBeUndefined();
    expect(sessionBasis(chain())).toBeUndefined();
});
