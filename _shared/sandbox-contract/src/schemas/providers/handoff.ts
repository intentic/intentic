import { z } from "zod";
import { type CacheClock, tokensLabel } from "../keep-warm.js";
import type { SandboxNotice } from "../../events/sandbox-notice.js";

// What a conversation hands the session that continues it after a spent usage allowance, when the prompt cache is cold
// and continuing means reading the conversation again from scratch. Measured on real sessions before it was built
// (2026-10-09): context is ~94% tool output, and every call of the next turn re-reads
// whatever the session starts from, so the starting size sets the cost of the whole turn, not just of its first call.
//
//   carry    resume the session as it is: the model keeps everything, and re-reads all of it
//   trim     resume a copy of the session with older tool output cleared; every message and tool call stays
//   summary  a fresh session opened with a smaller model's summary and the last exchanges word for word
//
// The sandbox suggests one by the conversation's size; the person picks, on the card or as a standing setting.

export const HANDOFF_MODES = ["carry", "trim", "summary"] as const;
export const HandoffModeSchema = z.enum(HANDOFF_MODES);
export type HandoffMode = z.infer<typeof HandoffModeSchema>;

// The standing answer: `suggested` follows the size-based suggestion, anything else names one mode, used wherever it
// is available.
export const LimitHandoffSchema = z.enum(["suggested", ...HANDOFF_MODES]);
export type LimitHandoff = z.infer<typeof LimitHandoffSchema>;

// How many of the newest tool results a trimmed session keeps whole.
export const TRIM_KEEPS_RESULTS = 10;

export const HandoffOfferSchema = z.object({
    suggested: HandoffModeSchema.describe("The hand-off the sandbox would use unless told otherwise."),
    basis: z
        .enum(["size", "setting"])
        .describe("Why that one: the conversation's size (the sandbox's suggestion), or the owner's standing setting naming it."),
    carry: z
        .object({
            tokens: z.number().optional().describe("The context resuming the session re-reads. Absent where nothing measured it."),
        })
        .optional()
        .describe("Present where the session can be resumed as it is."),
    trim: z
        .object({
            tokens: z.number().describe("The estimated context a trimmed copy of the session starts from."),
            cleared: z.number().describe("How many older tool outputs trimming clears."),
        })
        .optional()
        .describe("Present where this runtime's session can be trimmed: a Claude Code session the sandbox holds."),
    summary: z
        .object({
            tokens: z.number().describe("The estimated context a fresh session opened with the summary starts from."),
            reads: z.number().optional().describe("The estimated tokens the summarising model reads once to write it."),
        })
        .optional()
        .describe("Present where a model is set for hand-off summaries (Sandbox ▸ Agent ▸ Jobs)."),
    chosen: HandoffModeSchema.optional().describe("The hand-off a person picked for this held turn, which every later send of it uses."),
});
export type HandoffOffer = z.infer<typeof HandoffOfferSchema>;

export const ChooseHandoffSchema = z.object({
    conversationId: z.string().min(1).describe("Which conversation's held turn."),
    handoff: HandoffModeSchema.describe("How the next send of the held turn continues the conversation."),
});
export type ChooseHandoff = z.infer<typeof ChooseHandoffSchema>;

export const handoffAvailable = (offer: HandoffOffer, mode: HandoffMode): boolean => offer[mode] !== undefined;

// The two lines the suggestion draws, in tokens of context. Measured on real sessions: under the first a
// trim saves little, and past the second a trimmed copy still holds every message and tool call, which is itself large.
// The first is also where an ordinary message to a cold chat is trimmed by itself (the daemon's cold-trim.ts). It was 150k
// for a held turn alone until 2026-12-29, so a 120k chat was trimmed after a pause and carried whole after a limit.
export const HANDOFF_CARRY_UNDER = 100_000;
export const HANDOFF_SUMMARY_OVER = 700_000;
// How long past its clock a cache is taken to be cold: an expiry edge stays whole. The trim and the composer that says it is
// coming both wait it out.
export const COLD_GRACE_MS = 30_000;

/** Whether a cache is certainly gone: past its lifetime and that margin. No clock, or half of one, never says so. */
export const cacheExpired = (cache: CacheClock | undefined, now: number): boolean =>
    cache !== undefined && Number.isFinite(cache.at) && Number.isFinite(cache.ttlMs) && cache.ttlMs > 0 && now > cache.at + cache.ttlMs + COLD_GRACE_MS;

// How large a long-lived session's context may grow before its next message starts a fresh session (session-rollover.ts). 150k
// sits under where a typical conversation here peaked (the spend ledger, 2026-10-13..27: median peak 172k), and a turn
// ending at 100-150k cost about $1 on average there against about $9 for one ending at 300-500k.
export const LONG_LIVED_FRESH_OVER = 150_000;

// How large an ordinary conversation's context must be before going on in a fresh session of it pays, which its composer
// then offers (agent.ts `startFresh`). A fresh session forgets what the old one learned and spends calls finding it again,
// about 19 at the median across 74 follow-up conversations opened here for exactly this (2026-12, 45 days), and wins that
// back on every later call, which re-reads less. Counted in calls: with the cache warm, 150k tokens are won back in about
// 28, a turn's worth, and 100k only in about 70; with it cold, where resuming writes the whole context again anyway, 100k
// in about 14 and 150k in about 3.
const FRESH_PAYS_OVER = 150_000;
const FRESH_PAYS_COLD_OVER = 100_000;
const FRESH_PAYS = ["now", "cold"] as const;
// The daemon's word, on a conversation's card, that a message there may ask for a fresh session (StartFreshSchema below),
// and when that is worth offering. Judged there rather than in the browser off `contextTokens`, so an older sandbox, which
// would ignore the ask, is never offered it, and neither is one the ask does not reach (a long-lived one, which starts
// fresh by itself, or one running on another machine).
export const FreshPaysSchema = z
    .enum(FRESH_PAYS)
    .describe(
        "Whether its next message would be cheaper in a fresh session of the same conversation (`startFresh` on the turn): `now` when its context is large enough that re-reading it on every call costs more than starting over, `cold` when that is only true once its prompt cache has expired (`promptCache`). Absent where starting fresh would not pay, for a long-lived conversation (it starts fresh by itself) and for one running on another machine.",
    );
export type FreshPays = z.infer<typeof FreshPaysSchema>;

/** When a session holding `tokens` of context is worth leaving for a fresh one: at once, only with its cache gone, or not. */
export const freshPaysAt = (tokens: number | undefined): FreshPays | undefined => {
    if (tokens === undefined || tokens < FRESH_PAYS_COLD_OVER) {
        return undefined;
    }
    return tokens >= FRESH_PAYS_OVER ? "now" : "cold";
};

// The composer's Start fresh, on one message (agent.ts `startFresh`): the chat, its card and its branch stay, only the
// model's memory of it starts over. Said rather than left to a missing `sessionId`, which the daemon does not read
// (registry/routing.ts sessionFor). A daemon that never sends `freshPays` ignores this.
export const StartFreshSchema = z
    .literal(true)
    .describe(
        "Answer this message in a fresh session of the same conversation: every message stays in the chat, but the model starts from a summary or the latest messages and where the work stands instead of re-reading all of it. Worth it on a conversation whose `freshPays` says so. Ignored by a conversation with no session to leave, and by a message said into a turn already running.",
    );

// The composer's "Everything", on one message (agent.ts `carryWhole`): the opposite ask to `startFresh`.
export const CarryWholeSchema = z
    .literal(true)
    .describe(
        "Answer this message in the session as it is, older tool output and all. Without it, a large session whose prompt cache is gone (expired, or kept for the account or model it ran on before) resumes as a copy with older tool output cleared, since going on means reading all of it again. Ignored where `startFresh` is given, and wherever nothing would have been trimmed.",
    );

// What a conversation's next message starts from, as its composer says before anything is sent (agent.nextMessage).
export const NextMessageQuerySchema = z.object({
    conversationId: z.string().min(1).describe("Which conversation's next message."),
});
export const NextMessageStartSchema = z.object({
    offer: HandoffOfferSchema.optional().describe(
        "The ways that message can go on, with the context each starts from; `suggested` is what happens unless it asks otherwise (`startFresh` for `summary`, `carryWhole` for `carry`). Absent where there is no choice: a small conversation, a running or held turn, a home, or one on another machine that would not be trimmed.",
    ),
});
export type NextMessageStart = z.infer<typeof NextMessageStartSchema>;

// The same, asked of the machine a conversation runs on (runner.contract.ts nextMessage): the session its next turn would
// resume there, and what that turn would be sent on, which only the asking sandbox knows.
export const AskNextMessageSchema = NextMessageQuerySchema.extend({
    sessionId: z.string().min(1),
    account: z.string().optional(),
    model: z.string().optional(),
});
export type AskNextMessage = z.infer<typeof AskNextMessageSchema>;

// The sandbox's suggestion for a session of `tokens` context: carry a small one (trimming saves little), trim the
// middle band (keeps almost everything at a fraction of the read), summarise a very large one (a trimmed copy still
// holds every message and tool call, which past ~700k is itself large). Falls to whatever is available.
export const suggestHandoff = (
    tokens: number | undefined,
    available: (mode: HandoffMode) => boolean,
    thresholds: { readonly carryUnder: number; readonly summaryOver: number } = { carryUnder: HANDOFF_CARRY_UNDER, summaryOver: HANDOFF_SUMMARY_OVER },
): HandoffMode | undefined => {
    const order: readonly HandoffMode[] =
        tokens === undefined || tokens < thresholds.carryUnder
            ? ["carry", "trim", "summary"]
            : tokens >= thresholds.summaryOver
              ? ["summary", "trim", "carry"]
              : ["trim", "summary", "carry"];
    return order.find((mode) => available(mode));
};

// How a held turn actually continued, told once as its re-run starts, which the transcript keeps as a row: what it
// started from beside what carrying the session whole would have re-read. `fellBack` names a hand-off that was asked for
// and could not be built (no session file to trim, no model answered for the summary), which went on with the short
// record hand-off instead.
export const HandedOffSchema = z.object({
    mode: HandoffModeSchema,
    tokens: z.number().optional().describe("The context the continuing session starts from, estimated."),
    from: z.number().optional().describe("What carrying the session whole would have re-read."),
    cleared: z.number().optional().describe("Older tool outputs a trimmed copy cleared."),
    model: z.string().optional().describe("The model that wrote the summary."),
    fellBack: z.boolean().optional(),
    reason: z.string().optional().describe("Why the requested hand-off could not be built."),
});
export type HandedOff = z.infer<typeof HandedOffSchema>;

export const handedOffNotice = (event: HandedOff): Extract<SandboxNotice, { code: "handedOff" }> => ({
    code: "handedOff",
    params: {
        mode: event.mode,
        ...(event.tokens === undefined ? {} : { tokens: tokensLabel(event.tokens) }),
        ...(event.from === undefined ? {} : { from: tokensLabel(event.from) }),
        ...(event.cleared === undefined ? {} : { cleared: event.cleared }),
        ...(event.model === undefined ? {} : { model: event.model }),
        ...(event.fellBack === true ? { fellBack: true } : {}),
        ...(event.reason === undefined ? {} : { reason: event.reason }),
    },
});

/** The transcript's line for how a held turn continued. */
export const handedOffLine = (event: HandedOff): string => {
    if (event.fellBack === true) {
        const line = event.mode === "trim"
            ? "Couldn't trim the session, so it was carried whole."
            : "Couldn't write a summary; started fresh from recent messages.";
        return event.reason === undefined ? line : `${line} Reason: ${event.reason}`;
    }
    const tokens = event.tokens === undefined ? undefined : tokensLabel(event.tokens);
    switch (event.mode) {
        case "carry":
            return tokens === undefined ? "Continued in the same session, re-reading all of it." : `Continued in the same session, re-reading ~${tokens} tokens.`;
        case "trim": {
            const cleared = event.cleared ?? 0;
            const size = tokens === undefined ? "" : ` to ~${tokens} tokens${event.from === undefined ? "" : ` from ${tokensLabel(event.from)}`}`;
            return `Continued trimmed${size}: ${cleared} old tool output${cleared === 1 ? "" : "s"} cleared.`;
        }
        case "summary":
            return `Continued in a fresh session from a summary${event.model === undefined ? "" : ` by ${event.model}`}.`;
    }
};

// HOW A LONG-LIVED SESSION STAYS CHEAP (the daemon's conversations/long-lived/session-rollover.ts; schemas/agents.ts
// `longLived`). It is one chat kept for good, a person's home for one, so its session would grow until the model's window forced a compaction, every call of every turn re-reading all
// of it on the way. Instead, once it has grown past the budget (`LONG_LIVED_FRESH_OVER`), or half of it with the
// prompt cache already cold, its next turn opens a fresh session: a summary where a model is set for hand-off summaries,
// the newest part of the conversation word for word, its subagents and what they hold, and a home's policy again. Its
// person may also start one fresh by hand, start a new topic (nothing of the old one but the person's standing
// preferences and the subagents), or delete its messages. The chat itself keeps every row unless they are deleted; only what
// the model re-reads starts over. Any other conversation starts fresh only where a message asks it to (`startFresh`), and is told
// the same way: why `asked`.
export const FRESH_START_WHYS = ["budget", "cold", "asked", "topic", "cleared"] as const;
export const FreshStartWhySchema = z.enum(FRESH_START_WHYS);
export type FreshStartWhy = z.infer<typeof FreshStartWhySchema>;

export const FreshStartSchema = z.object({
    why: FreshStartWhySchema.describe(
        "Why the conversation went on in a fresh session: it outgrew the budget (`budget`), it had grown past half of it while its prompt cache was already cold (`cold`), its person asked (`asked`), its person moved on to a new topic (`topic`), or its person deleted its messages (`cleared`).",
    ),
    from: z.number().optional().describe("The context the old session had grown to, in tokens. Absent where nothing measured it."),
    model: z.string().optional().describe("The model that wrote the summary the fresh session opened with."),
    summarized: z
        .boolean()
        .describe(
            "Whether a summary was written; false where the fresh session opened with the recent conversation alone. For a new topic, whether it carried the person's standing preferences, the one thing kept of the conversation before it.",
        ),
});
export type FreshStart = z.infer<typeof FreshStartSchema>;

export const freshStartNotice = (event: FreshStart): Extract<SandboxNotice, { code: "freshStart" }> => {
    const params: Extract<SandboxNotice, { code: "freshStart" }>["params"] = { why: event.why, summarized: event.summarized };
    if (event.from !== undefined) {
        params.from = tokensLabel(event.from);
    }
    if (event.model !== undefined) {
        params.model = event.model;
    }
    return { code: "freshStart", params };
};

/** The transcript's line for a fresh session, in the English the record keeps. */
export const freshStartLine = (event: FreshStart): string => {
    if (event.why === "topic") {
        return `New topic: started fresh${event.summarized ? ", with your standing preferences" : ""}.`;
    }
    if (event.why === "cleared") {
        return "Messages deleted: started fresh.";
    }
    const from = event.from === undefined ? "" : ` at ~${tokensLabel(event.from)} tokens`;
    const why =
        event.why === "budget"
            ? `Memory full${from}: fresh session`
            : event.why === "cold"
              ? `Idle too long to re-read${from}: fresh session`
              : "Started fresh, as you asked";
    const carried = event.summarized
        ? `, from a summary${event.model === undefined ? "" : ` by ${event.model}`}.`
        : ", from its recent messages.";
    return `${why}${carried}`;
};

// What `agent.run` takes to carry a conversation on instead of saying something: the press, what it was made on, and how a
// held turn hands its session over.
export const continueFields = {
    continues: z
        .literal(true)
        .optional()
        .describe(
            "Carry the conversation on from where its last turn stopped instead of saying anything: nothing of yours is added to the conversation, and `prompt` is ignored. A turn the sandbox still holds runs again as it was; otherwise the agent is told to continue in its own session. Refused while a turn is running.",
        ),
    // A press names what it was made on, so one made on a picture the conversation has left (another window pressed first,
    // the turn came back by itself and ended again) does nothing, rather than carrying on a turn nobody meant.
    offer: z
        .string()
        .optional()
        .describe(
            "With `continues`: the id of the `continue` offer you are taking (`chat.offers` on the conversation's card). Refused with CONFLICT once the conversation has moved past it, and nothing runs. Leave it out to carry on from wherever it stands.",
        ),
    carry: z
        .boolean()
        .optional()
        .describe(
            "With `continues`, where the turn the sandbox holds moves to another account of the same provider: keep its session (true) or open a fresh one seeded from the record (false). `handoff` says the same and more, and wins where both are given.",
        ),
    handoff: HandoffModeSchema.optional().describe(
        "With `continues`: how a turn a spent allowance held goes on. `carry` resumes its session as it is, `trim` resumes a copy with older tool output cleared, `summary` opens a fresh session with a summary. Leave it out for the one picked on the held turn, else the sandbox's setting.",
    ),
};
