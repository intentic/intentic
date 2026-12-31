import { randomUUID } from "node:crypto";
import { keyedLock } from "@intentic/base/async";
import type { ActiveTurn } from "../../agent/checkpoints/agent-steering.js";
import type { JournalledTurn } from "../../store/journals/turn-journal.js";
import { recordConversationPrompt, recordPrompt } from "../../sessions/search/transcript-search.js";
import type { PersistedAgent, PriorEnding } from "../registry/agents-store.js";
import type { ResumeRouting } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { HeldTurn } from "../../agent/run/turn/holds/held-turn.js";
import { type BeginTurn, type ConversationEffect, type ConversationEvent, decide, type ReplyOf, type SettleFlush } from "./conversation-decide.js";
import { createHoldingsIndex, type Holding, type Holdings, LET_GO_WAITS, type Share, STEER_HEARD, turnsArrive } from "./conversation-holdings.js";
import { type Booking, bookingOfItem, holdOf, NO_QUEUE, type TurnQueue, waitingOf } from "./conversation-queue.js";
import { type ConversationState, type HeldRecord, idleConversation, isDeleting, turnInFlight, writing } from "./conversation-state.js";
import { refusesArchived } from "./decide/holder-decide.js";
import type { StoredLimitHold } from "./limit-hold.js";

// One actor per conversation, each holding the conversation's state and applying events to it through `decide`, the
// only writer: an event is applied whole, synchronously, before any effect it named runs, so a claim is one atomic step
// and an effect that sends to the same conversation meets the state its own event left. The runner here performs the
// effects; the registry's books are the entries it writes through.

// The registry's half an actor writes through: the persisted entries, the roster broadcast, and the land probes.
export interface ConversationBooks {
    readonly entry: (id: string) => PersistedAgent | undefined;
    // ConversationActors.picked, read off the entry: the rule is the registry's (pick/standing-pick.ts pickedRouting).
    readonly picked: (held: HeldTurn) => ResumeRouting | undefined;
    // The turn's entry, and the run's journal row with it when one was filed; the next `persist` writes both as one.
    readonly open: (turn: BeginTurn, now: number, inFlight: JournalledTurn | undefined) => void;
    // The entry a scheduled send opens before any turn runs, resting idle; nothing for a conversation that has one.
    readonly book: (turn: BeginTurn, now: number) => void;
    // The same entry on disk alone, by the next `persist`, for a conversation whose first words are on their way; and off
    // the disk again when they open nothing (registry/kept-openings.ts).
    readonly keepOpening: (turn: BeginTurn, now: number) => void;
    readonly dropOpening: (id: string) => void;
    readonly settle: (id: string, flush: SettleFlush, now: number) => void;
    readonly abandon: (id: string, failure: string | undefined, now: number) => void;
    // A cancel ended the turn the card read as coming back (conversation-decide.ts onDropped).
    readonly stopped: (id: string, now: number) => void;
    // The settled turn was turned away at the door, its words handed back (turn-failure.ts turnedAwayEntry).
    readonly turnedAway: (id: string, over: PriorEnding) => void;
    // None of the words that refusal held wait any more: the entry goes back to the ending it set aside, its held turn
    // held again where that came back too (`holds`).
    readonly withdrawRefusal: (id: string, holds: boolean) => void;
    readonly bindSession: (id: string, sessionId: string, account: string | undefined) => void;
    readonly dropSession: (id: string) => void;
    readonly planTitle: (id: string, text: string) => void;
    readonly compacted: (id: string) => void;
    // The begun run's journal row, rewritten or deleted on its own.
    readonly journal: (id: string, entry: JournalledTurn) => Promise<void>;
    // The same row, for the next `persist` to write with whatever else it owes.
    readonly stageJournal: (id: string, entry: JournalledTurn) => void;
    readonly unjournal: (id: string) => Promise<void>;
    readonly persist: () => Promise<void>;
    // Once everything written so far is on disk, and rejects where the disk refuses it (store/conversations-db.ts).
    readonly flushed: () => Promise<void>;
    readonly reprobe: () => Promise<unknown>;
    readonly broadcast: () => void;
    // A broadcast a running turn's progress raises, naming the conversation whose card it moved: it may ride the next
    // send, a moment later, with the rest of a burst, and to a reader that asked for changes carry only the cards moved.
    readonly progress: (id: string) => void;
    // Forgets the entries and every projection cache kept beside them; the actors' own half goes first, in dispose.
    readonly remove: (ids: readonly string[]) => Promise<void>;
    // The queue onto the conversation's entry, or onto the opening kept for one with no entry yet, for the next `persist`
    // to write; nothing for one with neither.
    readonly queue: (id: string, queue: TurnQueue) => void;
    // A spent allowance's unfired hold onto the entry (undefined takes it off), for the next `persist` to write.
    readonly hold: (id: string, hold: StoredLimitHold | undefined) => void;
}

// A sent event's answer at once, and again once the effects that outlive the send (a write, a probe) have run and what they
// wrote is on disk, for a caller that must wait for them: a turn before its provider is called, a message before its
// sender lets go of it. Only the caller waits for the disk; the effects themselves and the board never do.
export interface Delivered<R> {
    readonly reply: R;
    readonly settled: Promise<R>;
}

export interface ConversationActors {
    readonly send: <E extends ConversationEvent>(conversationId: string, event: E, now?: number) => Delivered<ReplyOf<E>>;
    // Hears every event applied, with the state before and after it, once the new state stands and before its effects
    // run; answers the unsubscribe. What a pass that waits on a conversation reacts to instead of polling it (the resume
    // pass, a paused child's look, 2026-10-20). A listener must only note or schedule: it runs inside `send`.
    readonly observe: (listener: ConversationObserver) => () => void;
    // Once everything every conversation has written so far is on disk; rejects where the disk refuses it.
    readonly flushed: () => Promise<void>;
    // The actor's state, or undefined for a conversation this daemon has not heard from.
    readonly state: (conversationId: string) => ConversationState | undefined;
    // Every conversation with a state, so with anything held beside it either.
    readonly heardFrom: () => Iterable<string>;
    // What waits for the conversation's next turn, read back from its entry by the first ask after a restart.
    readonly queued: (conversationId: string) => TurnQueue;
    readonly running: (conversationId: string) => boolean;
    // Where a held turn goes again when nobody says otherwise: a person's pick made since (registry/pick/standing-pick.ts), or
    // undefined for where it was refused.
    readonly picked: (held: HeldTurn) => ResumeRouting | undefined;
    // Whether a turn would be refused as archived (refusesArchived), asked before a run is made for it.
    readonly archived: (conversationId: string) => boolean;
    // Being deleted for good right now (retire-hold.ts): nobody's words reach it, and nothing reopens it.
    readonly deleting: (conversationId: string) => boolean;
    // Narrower than `running`: a park or a chosen ending already counts as quiet enough to rebase under.
    readonly writing: (conversationId: string) => boolean;
    // Whether a land lease is shown right now; what a second land press is refused against.
    readonly landing: (conversationId: string) => boolean;
    // The live turn's session ahead of the settle that writes it, else the entry's.
    readonly sessionIdOf: (conversationId: string) => string | undefined;
    // Sessions of the turns running right now, the terminals list's "still working" signal.
    readonly liveSessionIds: () => string[];
    // Turns in flight per runner, derived rather than counted, so it cannot drift from a forgotten decrement.
    readonly inFlightByRunner: () => Map<string, number>;
    // One land at a time per conversation, later ones queued in arrival order; claimed synchronously, released once the
    // last queued one settles, whether or not it threw.
    readonly withLandLease: <T>(conversationId: string, fn: () => Promise<T>) => Promise<T>;
    // The same queue, without the card showing `landing`: for what must not race a land but lands none of this
    // conversation's work (retiring a settled child's checkout, measuring an ended turn's books, a child's sync with or
    // land into its parent's checkout, taken on the parent). Raised for it, the card says "Landing…" over nothing, and a
    // child's row comes out of its parent's folded tray for the second it runs (the board's childFold.waiting).
    readonly withLandLock: <T>(conversationId: string, fn: () => Promise<T>) => Promise<T>;
    // Holds the conversation against its own turns while a rewind restores files; refused (undefined) under a live turn
    // or another rewind.
    readonly withRewindLease: <T>(conversationId: string, fn: () => Promise<T>) => Promise<T | undefined>;
    // Resolves once no rewind, nor a retire that took the same lease (retire-hold.ts), holds the conversation: for a turn no
    // queue keeps (a loop's round, an automation's wake, one a parent sent its runner), which would be refused as busy.
    readonly untilLetGo: (conversationId: string) => Promise<void>;
    // Lends the conversation's live turn its hard-cancel and steering seam, once its begin is granted; both go as the turn's
    // phase ends.
    readonly registerTurn: (conversationId: string, turn: ActiveTurn) => void;
    // Words into the live turn's steering queue; false when no turn with one is live.
    readonly steer: (conversationId: string, text: string) => boolean;
    // Hard-cancels the live turn; false when nothing is registered.
    readonly abort: (conversationId: string) => boolean;
    // Whether a turn is in flight here, from its claim until its run has unwound (conversation-state.ts), and how many are
    // across the fleet; a machine mid-turn is never idle.
    readonly turnInFlight: (conversationId: string) => boolean;
    readonly activeTurnCount: () => number;
    // Conversations with a turn in flight, and those showing a land lease, maintained incrementally so callers like
    // working-now.ts never scan the whole persisted roster to find the handful that are active.
    readonly inFlightIds: () => readonly string[];
    readonly landingIds: () => readonly string[];
    // Every held turn, first recorded first (a re-record keeps its place); a snapshot, since the pass moves what it reads.
    readonly stranded: () => readonly Stranded[];
    // Every person's scheduled send waiting in a queue, one per message, with what it waits for: what the resume pass lets
    // go when that comes. Read off the actors, which every conversation with anything waiting has once boot has drained the queues it kept.
    readonly booked: () => readonly Booked[];
    // Every queue a refusal at the door holds with a message still waiting, oldest wait first: what the resume pass lets go
    // when the wall that turned it away comes down (a low-memory hold whose answer is to send once there is room).
    readonly refused: () => readonly Refused[];
    // One kind of what conversations hold beside their state, each conversation's share on its actor.
    readonly holdings: <V>(kind: Holding<V>) => Holdings<V>;
    // What still holds anything of this conversation's, by name: its actor, a stranded record, a holding's item held by
    // it or about it. Empty once it is gone.
    readonly traces: (conversationId: string) => readonly string[];
    // Every piece of these conversations' in-memory state, then their entries: the one way a conversation leaves.
    readonly dispose: (conversationIds: readonly string[]) => Promise<void>;
}

export type ConversationObserver = (conversationId: string, event: ConversationEvent, before: ConversationState, after: ConversationState) => void;

export interface Booked {
    readonly conversationId: string;
    // The booked message's id, which the release names, so only it goes and every other booking keeps its time.
    readonly id: string;
    readonly booking: Booking;
}

// A queue held by a refusal at the door, and since when its oldest waiting message has waited (ms).
export interface Refused {
    readonly conversationId: string;
    readonly since: number;
}

export interface Stranded {
    readonly conversationId: string;
    readonly record: HeldRecord;
}

interface Actor {
    state: ConversationState;
    // The live turn's hard-cancel and steering queue; transport, not state, since a callback is not a value.
    activeTurn: ActiveTurn | undefined;
    // Its share of every holding: records their owning module patches in place, waiters and timers, none of them values
    // `decide` could own.
    readonly held: Share;
}

// An effect is either done when it returns or leaves a promise; everything after an async one waits for it.
type Performed = void | Promise<unknown>;

type Performer<K extends ConversationEffect["kind"]> = (id: string, effect: Extract<ConversationEffect, { kind: K }>, now: number) => Performed;

// Where each effect lands: the books for the entries and the roster, the transcript index for the prompt.
const effectsOn = (books: ConversationBooks): { readonly [K in ConversationEffect["kind"]]: Performer<K> } => ({
    broadcast: () => books.broadcast(),
    progress: (id) => books.progress(id),
    persist: () => books.persist(),
    reprobe: () => books.reprobe(),
    "entry-opened": (_id, effect, now) => books.open(effect.turn, now, effect.inFlight),
    "entry-booked": (_id, effect, now) => books.book(effect.turn, now),
    "opening-kept": (_id, effect, now) => books.keepOpening(effect.turn, now),
    "opening-dropped": (id) => books.dropOpening(id),
    "journal-written": (id, effect) => books.journal(id, effect.entry),
    "journal-staged": (id, effect) => books.stageJournal(id, effect.entry),
    "journal-cleared": (id) => books.unjournal(id),
    "entry-settled": (id, effect, now) => books.settle(id, effect.flush, now),
    "entry-abandoned": (id, effect, now) => books.abandon(id, effect.failure, now),
    "entry-stopped": (id, _effect, now) => books.stopped(id, now),
    "entry-turned-away": (id, effect) => books.turnedAway(id, effect.over),
    "refusal-withdrawn": (id, effect) => books.withdrawRefusal(id, effect.holds),
    "session-bound": (id, effect) => books.bindSession(id, effect.sessionId, effect.account),
    "session-dropped": (id) => books.dropSession(id),
    "title-planned": (id, effect) => books.planTitle(id, effect.text),
    compacted: (id) => books.compacted(id),
    "session-prompt": (_id, effect) => recordPrompt(effect.sessionId, effect.prompt),
    "conversation-prompt": (id, effect) => recordConversationPrompt(id, effect.prompt),
    "queue-written": (id, effect) => books.queue(id, effect.queue),
    "hold-written": (id, effect) => books.hold(id, effect.hold),
});

// What waits for a conversation (ConversationActors.queued). An actor is made only for one whose entry kept something
// waiting: asking must not leave a trace.
const queuedIn =
    (actors: ReadonlyMap<string, Actor>, books: Pick<ConversationBooks, "entry">, actorOf: (id: string) => Actor) =>
    (id: string): TurnQueue => {
        const stored = books.entry(id)?.queue;
        return actors.get(id)?.state.queue ?? (stored === undefined || stored.items.length === 0 ? (stored ?? NO_QUEUE) : actorOf(id).state.queue);
    };

// Whether a turn on the conversation would be refused as archived, read off the same entry `begin` reads.
const archivedIn =
    (books: Pick<ConversationBooks, "entry">) =>
    (id: string): boolean =>
        refusesArchived(books.entry(id));

// The booked messages among the actors' queues, each with what it waits for (ConversationActors.booked).
const bookedIn =
    (actors: ReadonlyMap<string, Actor>) =>
    (): readonly Booked[] =>
        [...actors].flatMap(([conversationId, { state }]) =>
            state.queue.items.flatMap((item) => {
                const booking = bookingOfItem(item);
                return booking === undefined ? [] : [{ conversationId, id: item.id, booking }];
            }),
        );

const refusedIn =
    (actors: ReadonlyMap<string, Actor>) =>
    (): readonly Refused[] =>
        [...actors]
            .flatMap(([conversationId, { state }]) => {
                const waiting = waitingOf(state.queue);
                return holdOf(state.queue) !== "refused" || waiting.length === 0
                    ? []
                    : [{ conversationId, since: Math.min(...waiting.map((item) => item.queuedAt)) }];
            })
            .sort((a, b) => a.since - b.since);

// Turns in flight per runner (ConversationActors.inFlightByRunner), read off the running actors' entries.
const inFlightIn =
    (actors: ReadonlyMap<string, Actor>, books: Pick<ConversationBooks, "entry">, running: (id: string) => boolean) =>
    (): Map<string, number> => {
        const counts = new Map<string, number>();
        for (const id of [...actors.keys()].filter(running)) {
            const placement = books.entry(id)?.placement;
            const runner = placement?.kind === "worktree" ? placement.runner : undefined;
            if (runner !== undefined) {
                counts.set(runner, (counts.get(runner) ?? 0) + 1);
            }
        }
        return counts;
    };

// The listeners `observe` adds, and the telling of one applied event to each.
interface Observing {
    readonly observe: ConversationActors["observe"];
    readonly told: ConversationObserver;
}

const observersOf = (): Observing => {
    const observers = new Set<ConversationObserver>();
    return {
        observe: (listener) => {
            observers.add(listener);
            return () => {
                observers.delete(listener);
            };
        },
        // A listener that throws is its own fault and must not cost the sender its event, which already stands.
        told: (id, event, before, after) => {
            for (const observer of observers) {
                try {
                    observer(id, event, before, after);
                } catch {
                    // the event is applied whatever a listener does with it.
                }
            }
        },
    };
};

export const createConversationActors = (books: ConversationBooks): ConversationActors => {
    const actors = new Map<string, Actor>();
    // Lands queued per conversation, each behind the last however it ended.
    const landChain = keyedLock<string>();
    // Conversations holding a turn, in first-recorded order, so the resume pass meets them oldest first.
    const strandedOrder = new Set<string>();
    // Active turns and landing leases, maintained beside `strandedOrder` so O(1) counts and O(active) snapshots never
    // walk the whole roster.
    const inFlightOrder = new Set<string>();
    const landingOrder = new Set<string>();
    const indexStranded = (id: string, state: ConversationState): void => {
        if (state.resume.held === undefined) {
            strandedOrder.delete(id);
        } else {
            strandedOrder.add(id);
        }
        if (turnInFlight(state)) {
            inFlightOrder.add(id);
        } else {
            inFlightOrder.delete(id);
        }
        if (state.turn.landing) {
            landingOrder.add(id);
        } else {
            landingOrder.delete(id);
        }
    };

    const actorOf = (id: string): Actor => {
        const existing = actors.get(id);
        if (existing !== undefined) {
            return existing;
        }
        const fresh: Actor = { state: idleConversation(books.entry(id)?.queue), activeTurn: undefined, held: new Map() };
        actors.set(id, fresh);
        return fresh;
    };
    const holdings = createHoldingsIndex((holder, create) => (create ? actorOf(holder) : actors.get(holder))?.held);

    const performers = effectsOn(books);
    const perform = (id: string, effect: ConversationEffect, now: number): Performed =>
        (performers[effect.kind] as Performer<ConversationEffect["kind"]>)(id, effect, now);

    // In order: each effect runs at once until one returns a promise, and every later one runs after it settles.
    const run = (id: string, effects: readonly ConversationEffect[], now: number): Promise<void> => {
        let tail: Promise<unknown> | undefined;
        for (const effect of effects) {
            if (tail === undefined) {
                const performed = perform(id, effect, now);
                tail = performed instanceof Promise ? performed : undefined;
            } else {
                tail = tail.then(() => perform(id, effect, now));
            }
        }
        return tail === undefined ? Promise.resolve() : tail.then(() => undefined);
    };

    const observing = observersOf();
    // Its own listener before any other's, so a turn on its way reads begun to everything told after it.
    observing.observe(turnsArrive(holdings));

    const send = <E extends ConversationEvent>(id: string, event: E, now: number = Date.now()): Delivered<ReplyOf<E>> => {
        const actor = actorOf(id);
        const before = actor.state;
        const decision = decide(before, event, now, books.entry(id));
        actor.state = decision.state;
        if (turnInFlight(before) && !turnInFlight(decision.state)) {
            actor.activeTurn = undefined;
        }
        indexStranded(id, decision.state);
        observing.told(id, event, before, decision.state);
        const done = run(id, decision.effects, now);
        return {
            reply: decision.reply,
            get settled() {
                return done.then(books.flushed).then(() => decision.reply);
            },
        };
    };

    const running = (id: string): boolean => actors.get(id)?.state.phase.kind === "running";

    const sessionIdOf = (id: string): string | undefined => actors.get(id)?.state.turn.sessionId ?? books.entry(id)?.sessionId;

    return {
        send,
        observe: observing.observe,
        flushed: books.flushed,
        state: (id) => actors.get(id)?.state,
        heardFrom: () => actors.keys(),
        queued: queuedIn(actors, books, actorOf),
        running,
        picked: books.picked,
        archived: archivedIn(books),
        deleting: (id) => isDeleting(actors.get(id)?.state),
        writing: (id) => {
            const actor = actors.get(id);
            return actor !== undefined && writing(actor.state);
        },
        landing: (id) => actors.get(id)?.state.turn.landing === true,
        sessionIdOf,
        liveSessionIds: () =>
            [...actors.keys()].filter(running).flatMap((id) => {
                const sessionId = sessionIdOf(id);
                return sessionId === undefined ? [] : [sessionId];
            }),
        inFlightByRunner: inFlightIn(actors, books, running),
        withLandLease: async (id, fn) => {
            send(id, { kind: "land-leased" });
            try {
                return await landChain(id, fn);
            } finally {
                send(id, { kind: "land-released" });
            }
        },
        withLandLock: (id, fn) => landChain(id, fn),
        withRewindLease: async (id, fn) => {
            if (!send(id, { kind: "rewind-leased" }).reply) {
                return undefined;
            }
            try {
                return await fn();
            } finally {
                send(id, { kind: "rewind-released" });
            }
        },
        untilLetGo: async (id) => {
            // One being deleted is not waited out: what comes for it is refused.
            const waits = (state: ConversationState | undefined): boolean => state?.phase.kind === "rewinding" && !isDeleting(state);
            if (!waits(actors.get(id)?.state)) {
                return;
            }
            const free = Promise.withResolvers<void>();
            const unobserve = observing.observe((conversationId, _event, _before, after) => {
                if (conversationId === id && !waits(after)) {
                    free.resolve();
                }
            });
            // A dispose lets go too, with no event to hear.
            const wait = randomUUID();
            holdings.holdings(LET_GO_WAITS).hold(id, wait, free.resolve);
            await free.promise;
            holdings.holdings(LET_GO_WAITS).drop(wait);
            unobserve();
        },
        registerTurn: (id, turn) => {
            actorOf(id).activeTurn = turn;
        },
        steer: (id, text) => {
            const taken = actors.get(id)?.activeTurn?.steering?.push(text) ?? false;
            if (taken) {
                // A wait parked in this turn hands it back, so the words are read now and not when the wait runs out.
                for (const heard of holdings.holdings(STEER_HEARD).of(id)) {
                    heard();
                }
            }
            return taken;
        },
        abort: (id) => {
            const turn = actors.get(id)?.activeTurn;
            turn?.abort();
            return turn !== undefined;
        },
        turnInFlight: (id) => turnInFlight(actors.get(id)?.state),
        activeTurnCount: () => inFlightOrder.size,
        inFlightIds: () => [...inFlightOrder],
        landingIds: () => [...landingOrder],
        stranded: () =>
            [...strandedOrder].flatMap((conversationId) => {
                const record = actors.get(conversationId)?.state.resume.held;
                return record === undefined ? [] : [{ conversationId, record }];
            }),
        booked: bookedIn(actors),
        refused: refusedIn(actors),
        holdings: holdings.holdings,
        traces: (id) => [...(actors.has(id) ? ["actor"] : []), ...(strandedOrder.has(id) ? ["stranded"] : []), ...holdings.traces(id)],
        dispose: async (ids) => {
            const owed = holdings.release(new Set(ids));
            for (const id of ids) {
                actors.delete(id);
                strandedOrder.delete(id);
                inFlightOrder.delete(id);
                landingOrder.delete(id);
            }
            // Only once the actors are gone, so an owner letting go of an item meets none of them.
            for (const drop of owed) {
                drop();
            }
            await books.remove(ids);
        },
    };
};
