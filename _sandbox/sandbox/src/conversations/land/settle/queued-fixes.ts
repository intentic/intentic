import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { agentBlockers, blockersOf, landConflictPrompt, userBlockers } from "@intentic/sandbox-contract/events/land-conflict";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { speakerVoice, type TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { Logger } from "pino";
import type { DomainEvents } from "../../../seams/domain-events.js";
import { spokenBy } from "../../../seams/turn-speaker.js";
import type { TurnStarter } from "../../../seams/turn-starter.js";
import { opt } from "../../../opt.js";
import type { ConversationActors } from "../../actor/conversation-actors.js";
import type { AgentsRegistry } from "../../registry/agents-registry.js";
import { conversationProfile, type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";

// A LAND CONFLICT'S FIX PRESSED WHILE ITS CONVERSATION'S TURN RUNS, KEPT HERE RATHER THAN IN A WINDOW (contract
// schemas/queued-fix.ts). Said into a running turn, a rebase would derail that turn's work and its own, so the review's
// Fix press mid-turn means "ask it once this turn ends". The editor held that promise in the window that took the press:
// a reload took it back, and another window never saw it. Here it waits on the conversation itself (its actor's events,
// conversation-actors.ts `observe`), and once no turn, land or rewind holds it, reads the clash again and hands it back
// the way the review's own press does: in the presser's voice, as the `land-conflict` errand, with the same prompt.
//
// It holds while there is something for it to do. A clash that has since gone is withdrawn (and the stale refusal
// re-judged, so the card leaves Attention); one only the person's own uncommitted edits hold, or a land that could not
// reach the workspace at all, is refused, since no turn can fix either; a conversation discarded meanwhile withdraws it.
// Asked, it stands as `asked` until the turn it started ends, which is what the review's "Fixing…" lasts as long as.
// What became of one that ended without asking stays for every window to read, one that connects later included,
// until it is put away or replaced. Memory only: a restart forgets it.

// How long an ended one is kept for a window to hear, and how many at most.
const KEPT_MS = 24 * 60 * 60 * 1000;
const MOST_KEPT = 20;

export interface QueuedFixDeps {
    readonly conversations: Pick<ConversationActors, "observe" | "running" | "landing" | "state">;
    readonly events: Pick<DomainEvents, "subscribe">;
    readonly agents: Pick<AgentsRegistry, "entry">;
    /** What still blocks the conversation's refused land, read again against the workspace now (review.ts liveConflicts). */
    readonly conflictsOf: (entry: IsolatedAgent) => Promise<readonly LandConflict[]>;
    /** Re-judges a refusal whose premise has gone, so the card leaves Attention (land-by-hand.ts, `measure`). */
    readonly rejudge: (entry: IsolatedAgent) => Promise<void>;
    readonly turns: Pick<TurnStarter, "say">;
    /** Every window hears the queue moved (runtime domain `intents`). */
    readonly changed: () => void;
    readonly logger: Pick<Logger, "warn" | "info">;
    readonly now?: () => number;
    /** Runs a check after the event that called for it: an observer only notes and schedules. */
    readonly later?: (run: () => void) => void;
}

export interface QueueFixRequest {
    readonly agent: string;
    /** Who pressed, as shown. */
    readonly by: string | undefined;
    /** Whose words the ask is, as the door verified them (seams/turn-speaker.ts speakerOf). */
    readonly speaker: TurnSpeaker | undefined;
    /** The areas the presser holds, which the turn they start works in. */
    readonly areas: readonly string[] | undefined;
}

/** A take-back of one already asking, which is past taking back. */
export class QueuedFixFiring extends Error {
    constructor() {
        super("the queued fix is already being asked");
    }
}

export interface QueuedFixes {
    /** Queues the fix, replacing whatever stood for the conversation; asks at once when no turn holds it. */
    readonly queue: (request: QueueFixRequest) => QueuedFix;
    /** Oldest first. */
    readonly list: () => readonly QueuedFix[];
    /**
     * Takes back a waiting one, or puts away an ended one; false for none, or when `fix` names one since replaced.
     * Throws QueuedFixFiring while it asks.
     */
    readonly drop: (agent: string, fix?: string) => boolean;
    readonly stop: () => void;
}

interface Held {
    record: QueuedFix;
    readonly speaker: TurnSpeaker | undefined;
    readonly areas: readonly string[] | undefined;
    // The run the ask went into, once known: the one it started or was said into, else the next to begin.
    run?: string | undefined;
}

const ENDED: ReadonlySet<QueuedFix["state"]> = new Set(["withdrawn", "refused", "failed"]);

type Ending = Pick<QueuedFix, "state"> & Partial<Pick<QueuedFix, "why" | "files" | "repos" | "reason">>;

// What the clash read now asks of a fix: a prompt for its agent, or the ending that says why there is none.
const verdictOf = (conflicts: readonly LandConflict[]): { readonly prompt: string } | Ending => {
    const blockers = blockersOf(conflicts);
    if (agentBlockers(blockers).length > 0) {
        return { prompt: landConflictPrompt(conflicts) };
    }
    const yours = userBlockers(blockers).length;
    return yours > 0
        ? { state: "refused", why: "workspace", files: yours }
        : { state: "refused", why: "unreachable", repos: conflicts.map((conflict) => conflict.repo) };
};

// What stands for each conversation, and how an ended one is kept for the windows to hear.
const keeperOf = (deps: QueuedFixDeps) => {
    const now = deps.now ?? Date.now;
    const held = new Map<string, Held>();
    const prune = (): void => {
        const ended = [...held.values()].filter((one) => ENDED.has(one.record.state));
        const cutoff = now() - KEPT_MS;
        ended.forEach((one, index) => {
            if ((one.record.settledAt ?? 0) < cutoff || index < ended.length - MOST_KEPT) {
                held.delete(one.record.agent);
            }
        });
    };
    // Still the one standing for its conversation: a press since replaced it, or a drop put it away.
    const current = (one: Held): boolean => held.get(one.record.agent) === one;
    const settle = (one: Held, ending: Ending): void => {
        if (!current(one)) {
            return;
        }
        one.record = { ...one.record, ...ending, settledAt: now() };
        deps.logger.info({ agent: one.record.agent, state: one.record.state, why: one.record.why }, "queued fix: ended without asking");
        prune();
        deps.changed();
    };
    // Spent, or its conversation gone: nothing left to say.
    const forget = (id: string): void => {
        held.delete(id);
        deps.changed();
    };
    return { held, now, current, settle, forget };
};
type Keeper = ReturnType<typeof keeperOf>;

// Reads the clash again and, when a turn can fix what is left, hands it back the way the review's own press does.
const fireWith = (deps: QueuedFixDeps, keep: Keeper) => {
    const ask = async (one: Held, entry: IsolatedAgent, prompt: string): Promise<void> => {
        const receipt = await deps.turns.say({
            voice: one.speaker === undefined ? "person" : speakerVoice(one.speaker),
            turn: {
                ...conversationProfile(entry),
                conversationId: entry.id,
                prompt,
                errand: "land-conflict",
                ...spokenBy(one.speaker),
                ...opt("areas", one.areas),
            },
        });
        if (!keep.current(one)) {
            return;
        }
        if (!("delivered" in receipt)) {
            keep.settle(one, { state: "failed", reason: "invalid" in receipt ? receipt.invalid : receipt.why });
            return;
        }
        one.run = receipt.run;
        one.record = { ...one.record, state: "asked", settledAt: keep.now() };
        deps.logger.info({ agent: entry.id, delivered: receipt.delivered }, "queued fix: asked");
        deps.changed();
    };

    return async (one: Held): Promise<void> => {
        one.record = { ...one.record, state: "asking" };
        deps.changed();
        try {
            const entry = deps.agents.entry(one.record.agent);
            if (entry === undefined || !isIsolated(entry)) {
                keep.settle(one, { state: "withdrawn", why: "gone" });
                return;
            }
            const conflicts = await deps.conflictsOf(entry);
            if (conflicts.length === 0) {
                // The refusal holding the card in Attention has lost its premise: only a land retires it.
                await deps.rejudge(entry);
                keep.settle(one, { state: "withdrawn", why: "resolved" });
                return;
            }
            const verdict = verdictOf(conflicts);
            if ("prompt" in verdict) {
                await ask(one, entry, verdict.prompt);
            } else {
                keep.settle(one, verdict);
            }
        } catch (error) {
            deps.logger.warn({ err: error, agent: one.record.agent }, "queued fix: could not ask");
            keep.settle(one, { state: "failed", reason: errorMessage(error) });
        }
    };
};

// What moves a queued fix: its conversation freed (check), the run its ask went into, that run's end, and a discard.
const followWith = (deps: QueuedFixDeps, keep: Keeper, check: (id: string) => void): (() => void)[] => [
    deps.conversations.observe((conversationId) => {
        if (keep.held.get(conversationId)?.record.state === "waiting") {
            check(conversationId);
        }
    }),
    // An ask that went into the queue is in the next run to begin.
    deps.events.subscribe("run.began", ({ conversationId, run }) => {
        const one = keep.held.get(conversationId);
        if (one?.record.state === "asked" && one.run === undefined) {
            one.run = run;
        }
    }),
    // The turn the ask started is over: the ask is spent, and the review offers its presses again.
    deps.events.subscribe("run.settled", ({ conversationId, run }) => {
        const one = keep.held.get(conversationId);
        if (one?.record.state === "asked" && one.run === run) {
            keep.forget(conversationId);
        } else if (one?.record.state === "waiting") {
            check(conversationId);
        }
    }),
    deps.events.subscribe("conversations.forgotten", ({ ids }) => {
        for (const id of ids) {
            const one = keep.held.get(id);
            if (one?.record.state === "waiting") {
                keep.settle(one, { state: "withdrawn", why: "gone" });
            } else if (one?.record.state === "asked") {
                keep.forget(id);
            }
        }
    }),
];

export const createQueuedFixes = (deps: QueuedFixDeps): QueuedFixes => {
    const later = deps.later ?? ((run: () => void) => void setImmediate(run));
    const keep = keeperOf(deps);
    const { held } = keep;
    const fire = fireWith(deps, keep);

    // A turn, a land or a rewind holds the conversation: the fix waits for all three.
    const busy = (id: string): boolean => deps.conversations.running(id) || deps.conversations.landing(id) || deps.conversations.state(id)?.phase.kind === "rewinding";

    // Checked after the event that may have freed it, once the conversation's state stands.
    const scheduled = new Set<string>();
    const check = (id: string): void => {
        if (scheduled.has(id)) {
            return;
        }
        scheduled.add(id);
        later(() => {
            scheduled.delete(id);
            const one = held.get(id);
            if (one?.record.state === "waiting" && !busy(id)) {
                void fire(one);
            }
        });
    };
    const unsubscribe = followWith(deps, keep, check);

    return {
        queue: (request) => {
            const one: Held = {
                record: { id: randomUUID(), agent: request.agent, queuedAt: keep.now(), ...opt("by", request.by), state: "waiting" },
                speaker: request.speaker,
                areas: request.areas,
            };
            if (held.get(request.agent)?.record.state === "asking") {
                throw new QueuedFixFiring();
            }
            held.set(request.agent, one);
            deps.logger.info({ agent: request.agent }, "queued fix: waiting on the turn");
            deps.changed();
            check(request.agent);
            return one.record;
        },
        list: () => [...held.values()].map((one) => one.record),
        drop: (agent, fix) => {
            const one = held.get(agent);
            if (one === undefined || (fix !== undefined && one.record.id !== fix)) {
                return false;
            }
            if (one.record.state === "asking") {
                throw new QueuedFixFiring();
            }
            keep.forget(agent);
            return true;
        },
        stop: () => {
            for (const off of unsubscribe) {
                off();
            }
        },
    };
};
