import { type AgentStanding, supervising } from "@intentic/sandbox-contract/models/agent-standing";
import {
    type AgentAttention,
    type AgentChecklist,
    type AgentReaction,
    type AgentStatus,
    type AgentSummary,
    leftOpenAsks,
    leftOpenForYou,
    leftOpenMeanwhile,
} from "@intentic/sandbox-contract/schemas/agents";
import { keepWarmHorizon } from "@intentic/sandbox-contract/schemas/keep-warm";
import { freshPaysAt } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { opt } from "../../../opt.js";
import { supervisorOf } from "../../../auth/principal.js";
import { sealHeld } from "../../../auth/seal-scope.js";
import { queueView } from "../../actor/conversation-queue.js";
import { awaitingWake, type ConversationState, type TurnUsage } from "../../actor/conversation-state.js";
import { isLongLived } from "../../long-lived/long-lived.js";
import type { PersistedAgent, Postures, Social, Totals } from "../agents-store.js";
import { leavesCache } from "../pick/cache-left.js";
import { nextProfile, pickOf } from "../pick/standing-pick.js";

// Live context readings: how full the window is, how large it is, whether that is worth starting over from, and how long
// what is already cached stays cheap to re-send. One clause on the summary, since no reader wants one without the others.
const contextFill = (
    entry: PersistedAgent,
    state: ConversationState | undefined,
): Pick<AgentSummary, "contextTokens" | "contextWindow" | "freshPays" | "promptCache" | "keepWarm"> => {
    const fill = windowFill(entry, state);
    const pays = freshPaysAt(fill?.tokens);
    return {
        ...opt("contextTokens", fill?.tokens),
        ...opt("contextWindow", fill?.window),
        ...opt("freshPays", pays !== undefined && takesFreshStart(entry) ? pays : undefined),
        ...opt("promptCache", cacheClock(entry, state)),
        ...opt("keepWarm", state?.keepWarm),
    };
};

// Whether a message here may ask for a fresh session (`startFresh`): not a long-lived one's, which starts fresh by
// itself (long-lived/session-rollover.ts), nor one on a runner: a fresh session is seeded from the conversation's record, which is kept
// here and not where the runner opens the session, so it would start knowing nothing.
const takesFreshStart = ({ identity, placement }: PersistedAgent): boolean =>
    !isLongLived(identity) && !(placement.kind === "worktree" && placement.runner !== undefined);

// The live turn's reading, else the one the entry kept from its last settled turn (agents-store.ts `context`) while
// the session is still the one it measured. Without that fallback the card's hover lost its context row after every
// daemon restart and through every running Claude turn, whose loop reports the fill only as the turn ends (2026-12-18).
const windowFill = (entry: PersistedAgent, state: ConversationState | undefined): { readonly tokens: number; readonly window: number } | undefined => {
    const tokens = state?.turn.contextTokens;
    const window = state?.turn.contextWindow;
    if (tokens !== undefined && window !== undefined) {
        return { tokens, window };
    }
    const kept = entry.context;
    const session = state?.turn.sessionId ?? entry.sessionId;
    return kept !== undefined && kept.session === session ? kept : undefined;
};

// The cache's deadline, and how far a hold could reach where the daemon can keep it: its provider's refresh budget, less
// what a live hold already spent (the same cap arming applies, cache-keepwarm.ts). One the next message leaves behind, by a
// pick made since, is worth no hold.
const cacheClock = (entry: PersistedAgent, state: ConversationState | undefined): AgentSummary["promptCache"] => {
    const cache = state?.turn.promptCache;
    if (state === undefined || cache === undefined) {
        return undefined;
    }
    const { account, model } = nextProfile(entry);
    if (state.phase.kind !== "running" && leavesCache(entry.context, { session: entry.sessionId, account, model })) {
        return { ...cache, left: true };
    }
    const budget = state.turn.keepable?.budget;
    const spent = state.keepWarm?.ended === undefined ? (state.keepWarm?.refreshes ?? 0) : 0;
    return { ...cache, ...opt("keepableUntil", budget === undefined ? undefined : keepWarmHorizon(cache, budget - spent)) };
};

// Where the checklist stands, for a card rather than for a verdict: the live list while the daemon still holds it,
// else what the last turn recorded as left open. An empty list is no list, and says so by carrying nothing.
const checklistOf = (entry: PersistedAgent, state: ConversationState | undefined): AgentChecklist | undefined => {
    const live = state?.turn.checklist;
    if (live !== undefined) {
        if (live.length === 0) {
            return undefined;
        }
        const doing = live.filter((item) => item.status === "in_progress").length;
        return { done: live.filter((item) => item.status === "completed").length, total: live.length, ...opt("doing", doing > 0 ? doing : undefined) };
    }
    // The only reading that survives a daemon restart, and only for a turn that ended with work open: `unfinished` is
    // persisted, the runtime list is not.
    const steps = entry.unfinished?.steps;
    return steps === undefined ? undefined : { done: steps.total - steps.open, total: steps.total };
};

// What the actor keeps for its card between turns; nothing for a conversation this daemon has not heard from.
// A runner conversation's jobs and watches, which its runner holds, are listed after this daemon's own.
const cardReadings = (state: ConversationState | undefined): Partial<Pick<ConversationState, "loop" | "workflow" | "watches" | "jobs" | "scriptRuns" | "needs">> =>
    state === undefined
        ? {}
        : {
              ...state,
              jobs: state.runnerJobs.length === 0 ? state.jobs : [...state.jobs, ...state.runnerJobs],
              watches: state.runnerWatches.length === 0 ? state.watches : [...state.watches, ...state.runnerWatches],
          };

// The per-conversation overrides of a sandbox-wide default (absent means inherit), projected together since the card's
// menu and the chat's control read them together.
export const postures = (
    held: Postures,
): Partial<Pick<AgentSummary, "autoLand" | "limitPolicy" | "outagePolicy" | "stopPolicy" | "memoryPolicy" | "memoryKillPolicy" | "proceedWithoutAsking" | "avoidAccounts">> => ({
    ...opt("autoLand", held.autoLand),
    ...opt("limitPolicy", held.limit),
    ...opt("outagePolicy", held.outage),
    ...opt("stopPolicy", held.stopped),
    ...opt("memoryPolicy", held.memory),
    ...opt("memoryKillPolicy", held.memoryKill),
    ...opt("proceedWithoutAsking", held.proceed),
    ...opt("avoidAccounts", held.avoidAccounts),
});

// Flat presses grouped into the card's chips. Both orders come straight off press order — the emoji by whoever used it
// first, the names within one by who marked it first — so a second person pressing an existing chip never moves it.
const groupedReactions = (reactions: Social["reactions"]): AgentReaction[] | undefined => {
    if (reactions.length === 0) {
        return undefined;
    }
    const chips = new Map<string, AgentReaction>();
    for (const { emoji, email, name, at } of reactions) {
        const who = { email, ...(name !== undefined ? { name } : {}), at };
        const chip = chips.get(emoji);
        if (chip === undefined) {
            chips.set(emoji, { emoji, by: [who] });
        } else {
            chip.by.push(who);
        }
    }
    return [...chips.values()];
};

/** What a card stands at beside its turn: its status, and what it started that may still be going. */
export interface AtRest {
    readonly status: AgentStatus;
    readonly atWork: Pick<AgentStanding, "scriptRuns" | "subagents">;
    /** Whether a person has written since what it left open was read, and no closing has been read after. */
    readonly stale: boolean;
}

// Whether its closing was a report on the way: a turn is coming (`resuming`), or what it started still works (a subagent,
// a workflow run) and its report brings one, whose own closing says what is left (left-open.ts).
const goesOn = ({ status, atWork }: AtRest): boolean => status === "resuming" || supervising(atWork);

// What its closing left open, where the closing was for the card's reader. A supervised child's is its parent's to carry and
// is not read any more (left-open.ts eligible), but until 2026-12-30 the children of a parent on a runner had theirs read:
// what those records still hold would keep each in Attention, and on the board after its parent is archived (archive.ts goesWithParent).
const leftForReader = ({ identity, leftOpen }: PersistedAgent): PersistedAgent["leftOpen"] => (supervisorOf(identity) === undefined ? leftOpen : undefined);

// What the entry says the last turn left open, its checklist and what its closing named (conversations/left-open/),
// except while a turn is running, where it would be noise on a card already working through that very list. While it goes
// on, what its closing offers stays on the record and only what it asks is shown: a press on an offer would send an
// orchestrator a message about steps it is about to take (2026-12-25: seven of them under one question). Nor is a list a
// person has written since: the model that reads the closing takes seconds (6 at the median, 36 at worst, 2026-12-26),
// and until it answered, every reply ended on the questions just answered and the offers just carried out.
export const reportedOpenWork = (entry: PersistedAgent, state: ConversationState | undefined, now: AtRest): Partial<Pick<AgentSummary, "unfinished" | "leftOpen">> =>
    state?.phase.kind === "running"
        ? {}
        : { ...opt("unfinished", entry.unfinished), ...opt("leftOpen", now.stale ? undefined : goesOn(now) ? leftOpenMeanwhile(leftForReader(entry)) : leftOpenAsks(leftForReader(entry))) };

// The Attention flag for what the closing asked of a person, a question or something only they can do; work it left or
// offered raises nothing. Not while a turn runs, for the same reason, nor while it goes on. The question itself stays on
// the card. Raised for the wait, it flew a parent into Attention as its turn ended and back to Active as its subagent did
// (2026-12-23).
export const leftOpenFlag = (entry: PersistedAgent, state: ConversationState | undefined, now: AtRest): Pick<AgentAttention, "leftOpen"> =>
    state?.phase.kind !== "running" && !now.stale && !goesOn(now) && leftOpenForYou(leftForReader(entry)).length > 0 ? { leftOpen: true } : {};

// Written onto the entry at every change, so a conversation no actor has heard of since a restart shows it too.
// Less what the entry keeps in it that is on its way out already (actor/decide/outgoing-decide.ts), which waits for nobody.
export const queueClause = ({ queue }: PersistedAgent, state: ConversationState | undefined): Pick<AgentSummary, "queue"> => {
    const waits = state !== undefined && state.outgoing.length > 0 ? state.queue : queue;
    return waits === undefined || waits.revision === 0 ? {} : { queue: queueView(waits) };
};

// What the card says the conversation is: where it works, where it came from and as whom, its name, who answers for it
// and what people left on it, and the settings its last turn ran under.
const describe = ({ placement, identity, profile, social, sessionId, archivedAt, commits, freshPending, seal, pick, news }: PersistedAgent) => ({
    provider: profile.provider,
    harness: profile.harness,
    // `branches`: what it was started from and lands onto instead of the main line (land/branch-repos.ts).
    ...(placement.kind === "worktree" ? { branch: placement.branch, ...opt("runner", placement.runner), ...opt("branches", placement.branches) } : {}),
    ...opt("startIn", identity.startIn),
    ...opt("actsAs", identity.actsAs),
    ...opt("lastActsAs", profile.actsAs),
    ...opt("sessionId", sessionId),
    ...opt("origin", identity.origin),
    ...opt("extension", identity.extension),
    ...opt("startedBy", identity.startedBy),
    ...opt("owner", social.owner),
    // The fence it was born with, on the summary because visibleTo() filters summaries: without it every fenced reader's
    // board is empty, their own conversations included.
    ...opt("areas", identity.areas),
    ...opt("forkedFrom", identity.forkedFrom),
    ...opt("fresh", identity.fresh),
    ...opt("home", identity.home),
    ...opt("longLived", isLongLived(identity) ? (true as const) : undefined),
    // Whole here; every door frames it for its caller (auth/fleet-scope.ts framedSummary), a sealed card for a non-reader.
    ...opt("seal", seal === undefined ? undefined : sealHeld(seal)),
    ...opt("commits", commits),
    ...opt("freshPending", freshPending),
    ...opt("title", social.title?.text),
    ...opt("titleAction", social.title?.action),
    ...opt("titleShort", social.title?.short),
    ...opt("model", profile.model),
    ...opt("effort", profile.effort),
    ...opt("thinking", profile.thinking),
    ...opt("fast", profile.fast),
    ...opt("account", profile.account),
    ...opt("picked", pick === undefined ? undefined : pickOf(pick)),
    ...opt("landRequested", social.landRequested),
    ...opt("reactions", groupedReactions(social.reactions)),
    // Every person's answer rides out of the registry; auth/fleet-scope.ts framedSummary leaves each reader only their own.
    ...opt("participants", social.participants?.length === 0 ? undefined : social.participants),
    ...opt("notify", social.notify?.length === 0 ? undefined : social.notify),
    ...opt("tellWhenDone", social.tellWhenDone),
    // Every reader's marker rides out of the registry too; framedSummary leaves each caller only their own, in `seenAt`.
    ...opt("seenAt", social.seenAt),
    ...opt("seenBy", social.seenBy),
    ...opt("seenBefore", social.seenBefore),
    // What of its news was told, for framedSummary to make each reader's own `news` of.
    ...opt("told", news),
    ...opt("unsentAt", social.unsentAt),
    ...opt("archivedAt", archivedAt),
});

// The registry replaces an entry whole on every change and never edits one in place (agents-registry.ts `replace`), so
// what an entry says is projected once per entry rather than on every roster read. Shared between those reads, so a
// reader must not edit what it is handed; none does (auth/fleet-scope.ts frames a card by copying it).
const described = new WeakMap<PersistedAgent, ReturnType<typeof describe>>();

export const describedBy = (entry: PersistedAgent): ReturnType<typeof describe> => {
    const held = described.get(entry);
    if (held !== undefined) {
        return held;
    }
    const projected = describe(entry);
    described.set(entry, projected);
    return projected;
};

// Lifetime totals plus the running turn's not-yet-flushed usage, each shown once it is more than nothing, so a chip
// appears on content rather than as a column of zeros. Subagents: the running count from the roster its actors hold,
// the lifetime total from the entry, since the roster forgets a finished child.
export const spentBy = (totals: Totals, usage: TurnUsage, held: { readonly running: number; readonly total: number }) => {
    const costUsd = totals.costUsd + usage.costUsd;
    const inputTokens = totals.inputTokens + usage.inputTokens;
    const outputTokens = totals.outputTokens + usage.outputTokens;
    const toolUses = totals.toolUses + usage.toolUses;
    // The entry counts what its own turns started, so one opened for it at rest (a CI repair) is only in the roster
    // (`held`). Read off the entry alone, a card said nothing of the one subagent it was waiting on (2026-12-23).
    const subagents = { running: held.running, total: Math.max(held.total, totals.subagents + usage.subagents) };
    return {
        ...(costUsd > 0 ? { costUsd } : {}),
        ...(inputTokens > 0 ? { inputTokens } : {}),
        ...(outputTokens > 0 ? { outputTokens } : {}),
        ...(totals.turns > 0 ? { turns: totals.turns } : {}),
        ...(toolUses > 0 ? { toolUses } : {}),
        ...(subagents.total > 0 ? { subagents } : {}),
    };
};

// What the actor holds for the card: the live turn's readings, the checklist, and the loop, workflow, watches, jobs and runs
// its pumps last published. An empty list is turned absent, indistinguishable from never having watched.
const readingsOf = (entry: PersistedAgent, state: ConversationState | undefined) => {
    const { loop, workflow, watches, jobs, scriptRuns, needs } = cardReadings(state);
    return {
        ...contextFill(entry, state),
        ...opt("activity", state?.turn.activity),
        ...opt("checklist", checklistOf(entry, state)),
        ...(state?.phase.kind === "running" ? { startedAt: state.phase.startedAt } : {}),
        ...opt("landingSince", state?.turn.landingSince),
        ...opt("loop", loop),
        ...opt("workflow", workflow),
        ...(watches !== undefined && watches.length > 0 ? { watches: [...watches] } : {}),
        awaitingWake: state !== undefined && awaitingWake(state),
        ...(jobs !== undefined && jobs.length > 0 ? { jobs: [...jobs] } : {}),
        ...opt("scriptRuns", scriptRuns === undefined || scriptRuns.length === 0 ? undefined : [...scriptRuns]),
        ...(needs !== undefined && needs.length > 0 ? { needs: [...needs] } : {}),
    };
};

// An actor's state is replaced whole by every event (conversation-actors.ts `send`), and the readings read nothing
// else but the entry's own `unfinished` and `context` and the process's time zone, so they are projected once per state and entry:
// the cache clock's day boundary in particular is a time-zone computation a busy roster otherwise repeats per card.
const readings = new WeakMap<ConversationState, { readonly entry: PersistedAgent; readonly readings: ReturnType<typeof readingsOf> }>();

export const liveReadings = (entry: PersistedAgent, state: ConversationState | undefined): ReturnType<typeof readingsOf> => {
    if (state === undefined) {
        return readingsOf(entry, state);
    }
    const held = readings.get(state);
    if (held?.entry === entry) {
        return held.readings;
    }
    const projected = readingsOf(entry, state);
    readings.set(state, { entry, readings: projected });
    return projected;
};
