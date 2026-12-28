import { errorMessage } from "@intentic/base/errors";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import {
    type CacheClock,
    changedParts,
    type KeepWarm,
    type KeepWarmEnd,
    keepWarmDueAt,
    keepWarmHorizon,
    KEEP_WARM_MIN_TOKENS,
    KEEP_WARM_RESERVE_PERCENT,
} from "@intentic/sandbox-contract/schemas/keep-warm";
import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import type { Services } from "../../../composition.js";
import { deadlineKind, deadlines, type Deadlines } from "../../../conversations/actor/conversation-deadline.js";
import type { Holding } from "../../../conversations/actor/conversation-holdings.js";
import { holdOf, waitingOf } from "../../../conversations/actor/conversation-queue.js";
import { childrenAtWorkOf } from "../../../conversations/actor/subagent-roster.js";
import { opt } from "../../../opt.js";
import { watchEndOf } from "../../verification/watchers.js";
import { serviceability, type ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { recordFrame } from "../frames/frame-effects.js";
import { KEYED_PARTS } from "../prompt-fingerprint.js";
import { costOf } from "../settle/turn-settlement.js";
import { BUSY_RETRY_MS, KEEPABLE, type Keepable, liveHold, stopColdRequests } from "./keepable-request.js";
import { sumUsage, type UsageFrame } from "./turn-usage.js";

// Keep-warm: holding an idle conversation's prompt cache open by re-reading it shortly before it expires. This module
// owns the hold (when it is due, how far it may reach, why it ends); the provider that served the last turn owns the
// refresh itself and its prices (ProviderModule.warm, runtimes/claude/claude-warm.ts). One name for the fact that a
// conversation can be kept: `keepable`, in its holding (keepable-request.ts), in its state (turn.keepable) and on its card
// (promptCache.keepableUntil).

export type KeepWarmDeps = ServiceabilityDeps & Pick<Services, "agents" | "conversations" | "headroom" | "logger" | "usage">;

const REFRESHING: Holding<AbortController> = { name: "keep-warm refreshes", dropped: (controller) => controller.abort() };
// A hold the sandbox armed by itself, because something is about to wake its conversation (wakeReachOf): it ends once
// nothing is. A hold a person armed or moved is not one, and runs to the end they asked for.
const FOR_WAKE: Holding<true> = { name: "keep-warm for a coming wake" };
// Each live hold's next look, at the exact instant something about it is due.
const DUE = deadlineKind("keep-warm");

// Holds per account at once: every one re-reads its whole context on the same allowance.
const MAX_WARM_PER_ACCOUNT = 3;

const HOUR_MS = 3_600_000;
// What a hold for working subagents asks for: no end of its own, so the cap (what refreshing is worth) sets it, and the
// subagents finishing ends it sooner.
const SUBAGENTS_REACH_MS = 24 * HOUR_MS;
// How far past a watch's deadline its hold reaches: its last check still has to run, and the wake to start.
const WATCH_SLACK_MS = 5 * 60_000;

const dueOf = (deps: Pick<KeepWarmDeps, "conversations" | "logger">): Deadlines =>
    deadlines(deps.conversations, DUE, (conversationId, error) => deps.logger.warn({ err: error, conversationId }, "keep-warm: tending a hold failed"));

export type KeepWarmAnswer = { readonly ok: true } | { readonly refused: string };

// The next instant this hold needs looking at: its refresh, or the moment it ends by itself, whichever comes first.
const nextLookAt = (cache: { readonly at: number; readonly ttlMs: number }, kept: KeepWarm): number =>
    Math.min(kept.until, cache.at + cache.ttlMs >= kept.until ? Number.POSITIVE_INFINITY : keepWarmDueAt(cache));

// Sets the hold's one deadline, or clears it for a conversation with no live hold.
const schedule = (deps: KeepWarmDeps, conversationId: string, at: number | undefined, now: number): void => {
    const due = dueOf(deps);
    if (at === undefined) {
        due.clear(conversationId);
        return;
    }
    due.set(conversationId, at, () => tendKeepWarm(deps, conversationId), now);
};

const scheduleNext = (deps: KeepWarmDeps, conversationId: string, now: number): void => {
    const state = deps.conversations.state(conversationId);
    const kept = liveHold(deps, conversationId);
    const cache = state?.turn.promptCache;
    schedule(deps, conversationId, kept === undefined || cache === undefined ? undefined : nextLookAt(cache, kept), now);
};

/** Starts or moves a hold a person pressed for; `until` is shortened to what can honestly be kept, and refused when nothing can. */
export const armKeepWarm = (deps: KeepWarmDeps, conversationId: string, until: number, now: number = Date.now()): KeepWarmAnswer => {
    const answer = arm(deps, conversationId, until, now);
    if ("ok" in answer) {
        deps.conversations.holdings(FOR_WAKE).drop(conversationId);
    }
    return answer;
};

// Ends a hold where it stands: its deadline, what it was armed for, and the ending its card reads.
const endHold = (deps: KeepWarmDeps, conversationId: string, ended: { readonly reason: KeepWarmEnd; readonly detail?: string }, now: number): void => {
    const { conversations } = deps;
    schedule(deps, conversationId, undefined, now);
    conversations.holdings(FOR_WAKE).drop(conversationId);
    conversations.send(conversationId, { kind: "keep-warm-ended", reason: ended.reason, ...opt("detail", ended.detail) }, now);
};

// The furthest a hold can reach from here: what refreshing is worth. A live hold's refreshes count against the same
// budget, so re-arming cannot outrun what one cold resume is worth.
const furthestOf = (deps: Pick<KeepWarmDeps, "conversations">, conversationId: string, cache: CacheClock, budget: number): number =>
    keepWarmHorizon(cache, budget - (liveHold(deps, conversationId)?.refreshes ?? 0));

const arm = (deps: KeepWarmDeps, conversationId: string, until: number, now: number): KeepWarmAnswer => {
    const { conversations } = deps;
    const keepable = conversations.holdings(KEEPABLE).get(conversationId);
    const state = conversations.state(conversationId);
    const budget = state?.turn.keepable?.budget;
    const cache = state?.turn.promptCache;
    const cold = cache === undefined || cache.at + cache.ttlMs <= now;
    // A cold cache's request is let go (releaseColdRequest), which is not the same as never having had one.
    if (budget === undefined || (keepable === undefined && !cold)) {
        return { refused: "Nothing to keep warm: the last turn here was not one this sandbox can replay (a Claude subscription turn), or the sandbox restarted since." };
    }
    if (state?.phase.kind === "running") {
        return { refused: "A turn is running, and its own requests keep the cache warm." };
    }
    if (keepable === undefined || cold) {
        return { refused: "The cache is already cold: keeping it warm now would pay the whole re-read up front." };
    }
    const capped = Math.min(until, furthestOf(deps, conversationId, cache, budget));
    if (capped <= now) {
        return { refused: "The time it was to be kept until has already passed." };
    }
    const sharing = conversations
        .holdings(KEEPABLE)
        .entries()
        .filter(([id, other]) => id !== conversationId && other.account === keepable.account && liveHold(deps, id) !== undefined);
    if (sharing.length >= MAX_WARM_PER_ACCOUNT) {
        return { refused: `Already keeping ${MAX_WARM_PER_ACCOUNT} conversations warm on this account.` };
    }
    conversations.send(conversationId, { kind: "keep-warm-armed", until: capped }, now);
    scheduleNext(deps, conversationId, now);
    return { ok: true };
};

/** Stops a hold at once, and any refresh of it still in flight; a stop press leaves no ending on the card. */
export const dropKeepWarm = (deps: KeepWarmDeps, conversationId: string): void => {
    const { conversations } = deps;
    conversations.holdings(REFRESHING).get(conversationId)?.abort();
    conversations.holdings(FOR_WAKE).drop(conversationId);
    dueOf(deps).clear(conversationId);
    conversations.send(conversationId, { kind: "keep-warm-ended" });
};

/**
 * How far a hold for a wake that comes by itself asks to reach, or undefined where none is coming that a hold can meet.
 * Subagents at work report whenever they are done, so their hold has no end of its own. A watch always wakes its
 * conversation by its deadline (it fires, or it times out), so its hold pays wherever a hold can reach that deadline,
 * and is not started where it cannot: a watch given 24 hours would spend every refresh a resume is worth, and still wake
 * cold. One that ends before the cache does needs none.
 */
const wakeReachOf = (deps: Pick<KeepWarmDeps, "conversations">, conversationId: string, now: number): number | undefined => {
    if (childrenAtWorkOf(deps.conversations, conversationId) > 0) {
        return now + SUBAGENTS_REACH_MS;
    }
    const turn = deps.conversations.state(conversationId)?.turn;
    const endsAt = watchEndOf(deps.conversations, conversationId);
    if (endsAt === undefined || turn?.promptCache === undefined || turn.keepable === undefined) {
        return undefined;
    }
    const until = endsAt + WATCH_SLACK_MS;
    const needed = until > turn.promptCache.at + turn.promptCache.ttlMs;
    return needed && endsAt <= furthestOf(deps, conversationId, turn.promptCache, turn.keepable.budget) ? until : undefined;
};

/**
 * After a turn, arms a hold where something is about to wake the conversation by itself (`wakeReachOf`), whoever asked for
 * the turn and whatever became of its work, for a conversation of at least KEEP_WARM_MIN_TOKENS. Nothing else arms one
 * without a press. Until 2026-12-28 a person's turn was also held four hours for them to come back to, unless its work
 * had landed: one with nothing to land (a question, an edit git ignores) read as unfinished and was kept, and of 29 holds
 * that spent a refresh over nine days a person came back in time to five.
 */
export const autoKeepWarm = (
    deps: KeepWarmDeps,
    settled: { readonly conversationId: string; readonly failure: string | undefined },
    now: number = Date.now(),
): void => {
    const { conversationId } = settled;
    const tokens = deps.conversations.state(conversationId)?.turn.contextTokens ?? 0;
    if (settled.failure !== undefined || tokens < KEEP_WARM_MIN_TOKENS) {
        return;
    }
    const until = wakeReachOf(deps, conversationId, now);
    if (until === undefined) {
        return;
    }
    const answer = arm(deps, conversationId, until, now);
    if ("ok" in answer) {
        deps.conversations.holdings(FOR_WAKE).hold(conversationId, conversationId, true);
        return;
    }
    deps.logger.debug({ conversationId, reason: answer.refused }, "keep-warm: not armed after the turn");
};

// Whether what a hold for a coming wake was armed for still stands: a subagent at work, or a watch that ends inside it.
const wakeStillComing = (deps: Pick<KeepWarmDeps, "conversations">, conversationId: string, kept: KeepWarm): boolean =>
    childrenAtWorkOf(deps.conversations, conversationId) > 0 || (watchEndOf(deps.conversations, conversationId) ?? Number.POSITIVE_INFINITY) <= kept.until;

// A hold for a coming wake that is not coming any more, asked as a refresh falls due, so it ends without spending one. The
// wake has come already (whose turn took the hold), or never will: a child stopped, paused for a reset, or waiting on a
// person, a watch somebody stopped.
const outlivedWake = (deps: KeepWarmDeps, conversationId: string, kept: KeepWarm): boolean =>
    deps.conversations.holdings(FOR_WAKE).get(conversationId) !== undefined && !wakeStillComing(deps, conversationId, kept);

// A refresh that wrote more than this found the cache gone; the tail it adds (last answer, the refresh's own words) stays under it.
const rewriteCeiling = (contextTokens: number | undefined): number => Math.max(30_000, (contextTokens ?? 0) / 5);

type Refresh =
    | { readonly kind: "refreshed"; readonly at: number; readonly ttlMs: number; readonly readTokens: number }
    | { readonly kind: "ended"; readonly reason: KeepWarmEnd; readonly detail?: string }
    | { readonly kind: "stood-down" };

interface Heard {
    drift: string[] | undefined;
    opening: { readonly read: number; readonly written: number } | undefined;
    usage: UsageFrame | undefined;
    cachedAt: number | undefined;
    failure: Extract<AgentEvent, { kind: "error" }> | undefined;
}

// What one frame of a refresh adds to what the refresh has heard. A keyed part that moved stops it, though its request
// mostly lands all the same (a stopped CLI is given a moment to end, and it sends in that moment): verdictOf judges both.
const hear = (deps: KeepWarmDeps, keepable: Keepable, heard: Heard, event: AgentEvent, stop: () => void): void => {
    switch (event.kind) {
        case "init": {
            const moved = event.prompt === undefined || keepable.fingerprint === undefined ? [] : changedParts(keepable.fingerprint, event.prompt).filter((part) => KEYED_PARTS.includes(part));
            if (moved.length > 0) {
                heard.drift = moved;
                stop();
            }
            return;
        }
        case "prompt_cache":
            heard.opening = { read: event.readTokens, written: event.writtenTokens };
            return;
        case "usage":
            heard.usage = sumUsage(heard.usage, event);
            return;
        case "context_usage":
            heard.cachedAt = event.cachedAt ?? heard.cachedAt;
            return;
        case "allowance_usage":
        case "account_usage":
            recordFrame(deps, event, { provider: keepable.provider, account: keepable.account, record: () => undefined });
            return;
        case "error":
            // A tool call the model tried anyway ends the single allowed round; the refresh itself already landed.
            if (event.code !== "turn-cap") {
                heard.failure ??= event;
            }
            return;
        default:
            return;
    }
};

const verdictOf = (heard: Heard, aborted: boolean, contextTokens: number | undefined, fallback: { readonly at: number; readonly ttlMs: number }): Refresh => {
    const opening = heard.opening;
    const read = opening !== undefined && opening.read > 0 && opening.written <= rewriteCeiling(contextTokens);
    // A request that landed on the cache did so whatever part was said to have moved: the entry was read, so it lives on.
    // The CLI resumes a session on the system prompt it was saved with, so a different one here changes nothing it sends.
    // A read restarts the entry under the lifetime it was written with; the refresh's own tail may go in under another.
    if (read && (heard.drift !== undefined || (!aborted && heard.failure === undefined))) {
        return { kind: "refreshed", at: heard.cachedAt ?? fallback.at, ttlMs: fallback.ttlMs, readTokens: opening.read };
    }
    if (heard.drift !== undefined) {
        return { kind: "ended", reason: "changed", detail: heard.drift.join(", ") };
    }
    if (aborted) {
        return { kind: "stood-down" };
    }
    if (heard.failure !== undefined) {
        return { kind: "ended", reason: heard.failure.code === "rate_limit" ? "allowance" : "failed", detail: heard.failure.message };
    }
    if (opening === undefined) {
        return { kind: "ended", reason: "failed", detail: "No request reached the provider." };
    }
    return { kind: "ended", reason: "cold", detail: `a refresh wrote ${opening.written} tokens again` };
};

// The ledger row a refresh leaves: billed like a turn, marked as not being one.
const recordRefresh = (deps: KeepWarmDeps, conversationId: string, keepable: Keepable, heard: Heard, verdict: Refresh): void => {
    if (heard.usage === undefined) {
        return;
    }
    void deps.usage
        .record({
            provider: keepable.provider,
            account: keepable.account,
            ...opt("model", keepable.model),
            harness: keepable.harness,
            outcome: verdict.kind === "ended" && verdict.reason !== "cold" ? "error" : "ok",
            conversationId,
            purpose: "keep-warm",
            ...costOf(heard.usage),
        })
        .catch((error: unknown) => deps.logger.warn({ err: error }, "keep-warm: ledger append failed"));
};

/** One refresh of one conversation's cache: sent by its provider, heard out, recorded, and judged. */
const refreshCache = async (deps: KeepWarmDeps, conversationId: string, keepable: Keepable, now: number = Date.now()): Promise<Refresh> => {
    const { conversations } = deps;
    const state = conversations.state(conversationId);
    const fallback = { at: now, ttlMs: state?.turn.promptCache?.ttlMs ?? HOUR_MS };
    const controller = new AbortController();
    conversations.holdings(REFRESHING).hold(conversationId, conversationId, controller);
    const heard: Heard = { drift: undefined, opening: undefined, usage: undefined, cachedAt: undefined, failure: undefined };
    try {
        for await (const event of keepable.send(controller.signal)) {
            // A turn that began meanwhile refreshes the cache itself.
            if (conversations.state(conversationId)?.phase.kind !== "idle") {
                controller.abort();
            }
            hear(deps, keepable, heard, event, () => controller.abort());
        }
    } catch (error) {
        heard.failure ??= { kind: "error", message: errorMessage(error) };
    } finally {
        conversations.holdings(REFRESHING).drop(conversationId);
    }
    const verdict = verdictOf(heard, controller.signal.aborted, state?.turn.contextTokens, fallback);
    recordRefresh(deps, conversationId, keepable, heard, verdict);
    return verdict;
};

// Whether the account can afford another refresh, by the one serviceability rule: a refresh is itself a turn, so it
// stops where the rule says no turn runs, and short of that, once only the owner's reserve is left. Unmeasured goes on.
// Judged at the instant the pass tends, the one every other check of the hold reads, never a clock of its own.
const allowanceStop = async (deps: KeepWarmDeps, keepable: Keepable, now: number): Promise<{ readonly reason: KeepWarmEnd; readonly detail: string } | undefined> => {
    const state = await serviceability(deps, keepable.provider, keepable.account, keepable.model === undefined ? undefined : { id: keepable.model }, now);
    if (state.kind === "blocked") {
        return { reason: "failed", detail: state.reason };
    }
    if (state.kind === "spent") {
        return { reason: "allowance", detail: `${SPENT_UTILIZATION}%` };
    }
    return state.kind === "ready" && state.room <= KEEP_WARM_RESERVE_PERCENT ? { reason: "allowance", detail: `${Math.round(SPENT_UTILIZATION - state.room)}%` } : undefined;
};

// Why the cache this hold keeps is no longer the one the next turn reads; undefined while it still is.
const movedOn = (deps: KeepWarmDeps, conversationId: string, keepable: Keepable | undefined): string | undefined => {
    const entry = deps.agents.entry(conversationId);
    if (keepable === undefined || entry?.sessionId !== keepable.sessionId) {
        return "the conversation moved to another session";
    }
    return entry.profile.account !== undefined && entry.profile.account !== keepable.account ? "the conversation moved to another account" : undefined;
};

type ClockLook = { readonly kind: "due" | "wait" } | { readonly kind: "end"; readonly reason: KeepWarmEnd; readonly detail?: string };

// What the cache's clock says of a hold: it is over, nothing is due yet, or a refresh is due now.
const clockLook = (cache: { readonly at: number; readonly ttlMs: number } | undefined, kept: KeepWarm, now: number): ClockLook => {
    if (cache === undefined || cache.at + cache.ttlMs <= now) {
        return { kind: "end", reason: "cold", detail: "it expired before a refresh could run" };
    }
    if (now >= kept.until) {
        return { kind: "end", reason: "elapsed" };
    }
    return cache.at + cache.ttlMs >= kept.until || now < keepWarmDueAt(cache) ? { kind: "wait" } : { kind: "due" };
};

/** Arms what a settled turn leaves worth holding. Answers what stops following. */
export const followKeepWarm = (deps: KeepWarmDeps & Pick<Services, "events">): (() => void) =>
    deps.events.subscribe("run.settled", (settled) => autoKeepWarm(deps, settled));

/** One conversation's hold, looked at when its deadline falls: ended, looked at again later, or refreshed. */
export const tendKeepWarm = async (deps: KeepWarmDeps, conversationId: string, now: number = Date.now()): Promise<void> => {
    const { conversations } = deps;
    const state = conversations.state(conversationId);
    const kept = liveHold(deps, conversationId);
    if (state === undefined || kept === undefined) {
        schedule(deps, conversationId, undefined, now);
        return;
    }
    const end = (reason: KeepWarmEnd, detail?: string): void => endHold(deps, conversationId, { reason, ...opt("detail", detail) }, now);
    const entry = deps.agents.entry(conversationId);
    if (entry === undefined || entry.archivedAt !== undefined) {
        dropKeepWarm(deps, conversationId);
        return;
    }
    // Something is about to run on it, whose own requests keep the cache; a held queue runs nothing until a press, and a
    // booked message nothing until its time.
    if (state.phase.kind !== "idle" || (waitingOf(state.queue).length > 0 && holdOf(state.queue) === undefined)) {
        schedule(deps, conversationId, now + BUSY_RETRY_MS, now);
        return;
    }
    const keepable = conversations.holdings(KEEPABLE).get(conversationId);
    const moved = movedOn(deps, conversationId, keepable);
    if (moved !== undefined || keepable === undefined) {
        end("changed", moved);
        return;
    }
    const look = clockLook(state.turn.promptCache, kept, now);
    if (look.kind === "end") {
        end(look.reason, look.detail);
        return;
    }
    if (look.kind === "wait") {
        scheduleNext(deps, conversationId, now);
        return;
    }
    // Asked only once a refresh is due: until then a hold costs nothing either way.
    if (outlivedWake(deps, conversationId, kept)) {
        end("elapsed", "nothing is about to wake it any more");
        return;
    }
    const stop = await allowanceStop(deps, keepable, now);
    if (stop !== undefined) {
        end(stop.reason, stop.detail);
        return;
    }
    const verdict = await refreshCache(deps, conversationId, keepable, now);
    if (verdict.kind === "refreshed") {
        conversations.send(conversationId, { kind: "keep-warm-refreshed", at: verdict.at, ttlMs: verdict.ttlMs, readTokens: verdict.readTokens });
        scheduleNext(deps, conversationId, verdict.at);
    } else if (verdict.kind === "ended") {
        // Said in the log too: the card's word for it goes with the next turn, and the ledger's row says only `error`.
        deps.logger.info({ conversationId, reason: verdict.reason, detail: verdict.detail }, "keep-warm: a refresh ended the hold");
        end(verdict.reason, verdict.detail);
    }
};

/** Clears every deadline here, for a daemon shutting down; the holds and requests themselves go with the process. */
export const stopKeepWarm = (deps: Pick<KeepWarmDeps, "conversations" | "logger">): void => {
    dueOf(deps).clearAll();
    stopColdRequests(deps);
};
