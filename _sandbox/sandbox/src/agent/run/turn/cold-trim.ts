import type { ResumeReason } from "@intentic/sandbox-contract/events/resume";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { CacheClock } from "@intentic/sandbox-contract/schemas/keep-warm";
import { cacheExpired, HANDOFF_CARRY_UNDER, type HandedOff, type HandoffMode, type HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { TurnExperimentStamps } from "./turn-plan.js";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { opt } from "../../../opt.js";
import type { Services } from "../../../composition.js";
import type { PersistedAgent } from "../../../conversations/registry/agents-store.js";
import { leavesCache } from "../../../conversations/registry/pick/cache-left.js";
import { nextProfile } from "../../../conversations/registry/pick/standing-pick.js";
import type { ConversationTurn, TurnInput } from "../../../seams/turn-starter.js";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { chainContext, contextOf, type CopyEstimate, estimateCopy, readSessionChain, type SessionLine } from "../../providers/claude/claude-session-copy.js";
import { trimmedTurn } from "../../providers/limit-handoff.js";
import { armOf, EXPERIMENTS } from "../decide/experiments.js";
import { accountRouteOf } from "../decide/turn-facts.js";
import { PROMPT_CACHE_1H_MS, ttlFromCacheCreation } from "./prompt-cache.js";

export interface ColdTrimBasis {
    readonly promptCache: CacheClock | undefined;
    readonly contextTokens: number | undefined;
}

interface TrimOutcome<T> {
    readonly turn: T;
    readonly event: HandedOff | undefined;
    readonly stamps: TurnExperimentStamps;
}

// The re-runs of a spent allowance's held turn that already went on another way (handoff-way.ts).
const HANDED_OFF: ReadonlySet<ResumeReason> = new Set<ResumeReason>(["trimmed", "summarized"]);

// The turns a trim can reach, whatever the clock says: any that goes on in a Claude Code session, whoever serves the model:
// a message, a press on Continue, or a re-run of a turn something cut short or the door turned away, which goes on in that
// session just the same. Not one whose sender asked for the session whole, nor one held turn's hand-off already decides.
// A re-run and a session on another endpoint were left out until 2026-12-29: 10 messages the door had refused (in 45 days)
// and 37 follow-ups on an endpoint that keeps a cache five minutes (in 60) had read a large cold session whole.
const coldTrimReaches = (turn: TurnInput, held: boolean): boolean => {
    const { agent, harness } = withRuntimeDefaults(turn);
    return (
        capabilitiesOf(agent, harness).runtime === "claude-code" &&
        turn.sessionId !== undefined &&
        turn.forkOf === undefined &&
        turn.resumeAt === undefined &&
        (turn.resume === undefined || !HANDED_OFF.has(turn.resume)) &&
        turn.carryWhole !== true &&
        !held
    );
};

const large = (tokens: number | undefined): tokens is number => tokens !== undefined && tokens > HANDOFF_CARRY_UNDER;

/**
 * Whether a turn is trimmed: one a trim reaches, on a large session, whose cache is gone. Keep-warm refreshes the same clock,
 * and unknown timing never means cold. `left`: the turn goes where that cache is not, whatever its clock says.
 */
export const coldTrimEligible = (turn: TurnInput, basis: ColdTrimBasis, held: boolean, now: number, left = false): boolean =>
    coldTrimReaches(turn, held) && large(basis.contextTokens) && (left || cacheExpired(basis.promptCache, now));

// A basis this process measured itself, off the live turn's context frames. A boot starts every conversation's turn
// readings fresh (conversation-state.ts idleConversation), so the first follow-up after a restart has none: without the
// session file below, every cold resume after a restart carried its whole history (26 of 48 cold resumes over 100k
// tokens, 2026-10-19 to 11-06, all of them after a restart).
const measuredLive = (state: ColdTrimBasis | undefined): state is { promptCache: CacheClock; contextTokens: number } =>
    state?.promptCache !== undefined && state.contextTokens !== undefined;

// The same basis read back off the session file the trim reads anyway: the clock runs from the chain's last request
// (a read refreshes the entry as a write does), under the lifetime the newest write in the chain went in under, or an hour
// where no write names one: the longer of Anthropic's two, and the longest any provider was seen to keep one it publishes
// nothing about (Kimi, in the 60 days to 2026-12-29: 3 of 4 read back after 15 to 30 minutes, none of 4 from 47 on). So a
// guess can only call a cold cache warm. Undefined when the chain carries no stamped request to run it from.
export const sessionBasis = (chain: readonly SessionLine[]): ColdTrimBasis | undefined => {
    let at: number | undefined;
    let ttlMs: number | undefined;
    for (let index = chain.length - 1; index >= 0 && (at === undefined || ttlMs === undefined); index -= 1) {
        const entry = chain[index]?.entry;
        if (contextOf(entry) === undefined) {
            continue;
        }
        if (at === undefined) {
            const stamped = Date.parse(String(entry?.["timestamp"] ?? ""));
            if (!Number.isFinite(stamped)) {
                return undefined;
            }
            at = stamped;
        }
        ttlMs ??= ttlFromCacheCreation(entry?.message?.usage?.cache_creation ?? undefined);
    }
    return at === undefined ? undefined : { promptCache: { at, ttlMs: ttlMs ?? PROMPT_CACHE_1H_MS }, contextTokens: chainContext(chain) };
};

// A keep-warm refresh forks the session, so the session file never shows it, and one sent before the restart may still
// hold the cache open: the ledger row it left (cache-keepwarm.ts recordRefresh) moves the clock forward.
const refreshedSince = async (services: Services, conversationId: string, basis: ColdTrimBasis): Promise<ColdTrimBasis> => {
    const cache = basis.promptCache;
    if (cache === undefined) {
        return basis;
    }
    const rows = await services.usage.turns({ from: utcDayOf(cache.at) });
    const latest = rows.reduce(
        (newest, row) => (row.purpose === "keep-warm" && row.conversationId === conversationId && row.outcome === "ok" ? Math.max(newest, row.at) : newest),
        cache.at,
    );
    return { ...basis, promptCache: { ...cache, at: latest } };
};

// Whether the turn goes where its session's cache is not: on another account or model than the last one, picked since or
// named by the turn, or on the account the sandbox is about to move it to, its own being switched off or spent. Planning
// decides that move after the session is settled (turn-facts.ts accountRouteOf), so it is asked here first.
const goesElsewhere = async (services: Services, turn: ConversationTurn, entry: PersistedAgent): Promise<boolean> => {
    const { context } = entry;
    if (context === undefined) {
        return false;
    }
    const next = nextProfile(entry);
    const on = { session: turn.sessionId, account: turn.account ?? next.account, model: turn.model ?? next.model };
    if (leavesCache(context, on)) {
        return true;
    }
    const route = await accountRouteOf(services, { ...turn, ...withRuntimeDefaults(turn), ...opt("model", on.model) }, entry);
    // A move made because the cache is cold already is the clock's to say.
    return route.kind === "move" && route.cold !== true && leavesCache(context, { ...on, account: route.to });
};

// The basis the session file gives back, where it says the turn reads the whole of a large session again.
const coldByFile = async (services: Services, turn: ConversationTurn, entry: PersistedAgent, chain: readonly SessionLine[]): Promise<ColdTrimBasis | undefined> => {
    const basis = sessionBasis(chain);
    if (basis === undefined || !large(basis.contextTokens)) {
        return undefined;
    }
    // A refresh can only make a cold clock warm, so the ledger is read only for a session that reads cold on its own.
    const refreshed = cacheExpired(basis.promptCache, Date.now()) ? await refreshedSince(services, turn.conversationId, basis) : basis;
    return cacheExpired(refreshed.promptCache, Date.now()) || (await goesElsewhere(services, turn, entry)) ? refreshed : undefined;
};

// The session this turn resumes, where it is large, its cache is gone or left behind, and it holds something a trim would
// clear: what it holds and what a copy would. The composer says the same of a message not sent yet (next-message.ts).
export const coldSessionOf = async (
    services: Services,
    turn: ConversationTurn,
    held: boolean,
    state: ColdTrimBasis | undefined,
): Promise<{ readonly basis: ColdTrimBasis; readonly estimate: CopyEstimate } | undefined> => {
    if (!coldTrimReaches(turn, held) || (state?.contextTokens !== undefined && !large(state.contextTokens))) {
        return undefined;
    }
    try {
        const entry = services.agents.entry(turn.conversationId);
        // A runner's record drops its session as a turn on another account begins there, though the turn names it to resume.
        if (entry === undefined || (entry.sessionId !== turn.sessionId && entry.context?.session !== turn.sessionId)) {
            return undefined;
        }
        // Whatever this process measured itself is judged before any file is read; the rest once the file has given it back.
        const live = measuredLive(state) ? state : undefined;
        if (live !== undefined && !cacheExpired(live.promptCache, Date.now()) && !(await goesElsewhere(services, turn, entry))) {
            return undefined;
        }
        const read = await readSessionChain(await services.agentWorktrees.sessionStore(entry), turn.sessionId!, false);
        const basis = read === undefined ? undefined : (live ?? (await coldByFile(services, turn, entry, read.chain)));
        const estimate = read === undefined || basis === undefined ? undefined : estimateCopy(read.chain, basis.contextTokens);
        return basis === undefined || estimate === undefined || estimate.cleared === 0 ? undefined : { basis, estimate };
    } catch (error) {
        services.logger.warn({ err: error, conversationId: turn.conversationId }, "cold trim: could not inspect the session, carrying it whole");
        return undefined;
    }
};

// Both arms inspect the same session before assignment is stamped; one with nothing to trim is no experiment.
export const coldTrimTurn = async <T extends ConversationTurn>(
    services: Services,
    turn: T,
    settings: SandboxSettings,
    held: boolean,
    state: ColdTrimBasis | undefined,
): Promise<TrimOutcome<T> | undefined> => {
    const session = await coldSessionOf(services, turn, held, state);
    if (session === undefined) {
        return undefined;
    }
    const arm = armOf("coldTrim", settings, turn.conversationId);
    if (arm === false) {
        return { turn, event: undefined, stamps: EXPERIMENTS.coldTrim.stamps({ arm }) };
    }
    const trimmed = await trimmedTurn(services, turn, session.basis, { dropUnanswered: false });
    return {
        ...trimmed,
        stamps: EXPERIMENTS.coldTrim.stamps({ arm, ...opt("cleared", trimmed.event.fellBack ? undefined : trimmed.event.cleared) }),
    };
};

// One copy path before the runtime probe: a held hand-off owns its choice, every other follow-up may be trimmed, the message
// that takes the place of a turn held for another reason (an outage, a refusal at the door) with them.
// `way` is how this turn goes on from the held turn it replaces (handoff-way.ts). A re-run drops the message nobody
// answered, which it sends again; new words taking the held turn's place keep it, since nothing sends it again.
export const resumeTrimTurn = async <T extends ConversationTurn>(
    services: Services,
    turn: T,
    settings: SandboxSettings,
    held: { readonly contextTokens?: number | undefined; readonly handoff?: HandoffOffer | undefined } | undefined,
    basis: ColdTrimBasis | undefined,
    way: HandoffMode | undefined,
): Promise<TrimOutcome<T> & { readonly cold: boolean }> => {
    if (way === "trim") {
        return { ...(await trimmedTurn(services, turn, held, { dropUnanswered: turn.resume === "trimmed" })), stamps: {}, cold: false };
    }
    const cold = await coldTrimTurn(services, turn, settings, held?.handoff !== undefined, basis);
    return { turn: cold?.turn ?? turn, event: cold?.event, stamps: cold?.stamps ?? {}, cold: cold !== undefined };
};

// A copy on disk is not delivery: only a session the runtime resumes cleared this turn's history.
export const trimDelivery = <T extends TurnInput>(trim: TrimOutcome<T> & { readonly cold: boolean }, resumed: string | undefined): TrimOutcome<T> => {
    if (!trim.cold || resumed === trim.turn.sessionId) {
        return trim;
    }
    const stamps = { ...trim.stamps };
    delete stamps.coldTrimmed;
    return { turn: trim.turn, stamps, event: trim.event === undefined ? undefined : { mode: "trim", fellBack: true } };
};
