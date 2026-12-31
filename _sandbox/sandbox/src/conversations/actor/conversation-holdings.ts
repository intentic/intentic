import type { TurnSpeaker } from "@intentic/sandbox-contract/schemas/speaker";
import type { AgentEvent, AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { Departure } from "../departure/departure.js";
import type { ConversationActors, ConversationObserver } from "./conversation-actors.js";
import type { ClaimOutcome, ConversationEvent } from "./conversation-decide.js";
import type { QueuedItem } from "./conversation-queue.js";
import { keepsWaiting } from "./queue-waits.js";

// What conversations hold beside their state, by kind: each conversation's share sits on its actor, every item's id is
// indexed to its holder, and what no conversation holds waits in a bucket of its own. The actors registry lends each
// actor's share and releases through here, so its one dispose reaches every kind declared anywhere.

// A kind of thing conversations hold (parked cards, children, jobs, watches), declared once by the module whose records
// they are. `dropped` is how that module lets go of one a dispose took: a waiter to settle, a timer to clear.
export interface Holding<V> {
    readonly name: string;
    readonly dropped?: (value: V) => void;
}

// One kind's items across the fleet, each under an id unique to its kind. An item held by no conversation (a card raised
// outside any) waits in the conversationless bucket, which no dispose reaches.
export interface Holdings<V> {
    readonly get: (id: string) => V | undefined;
    readonly has: (id: string) => boolean;
    // Undefined for an item in the conversationless bucket as for no item at all.
    readonly holder: (id: string) => string | undefined;
    // One conversation's, in the order each was first held.
    readonly of: (conversationId: string) => readonly V[];
    // Every item with its id, the bucket's included, in the order each was first held.
    readonly entries: () => readonly (readonly [string, V])[];
    // Replaces whatever was filed under `id`. `about` is a second conversation the item concerns (a child's record in its
    // parent's collection), whose dispose takes it too.
    readonly hold: (holder: string | undefined, id: string, value: V, about?: string) => void;
    readonly drop: (id: string) => boolean;
    // Every item of the kind, everywhere, with no `dropped` for any: a suite's clean slate.
    readonly clear: () => void;
}

// One actor's share of every holding: by kind, then by item id. Keyed by the declaration itself, which any `Holding<V>`
// is assignable to.
export type Share = Map<Holding<never>, Map<string, unknown>>;

export interface HoldingsIndex {
    readonly holdings: <V>(kind: Holding<V>) => Holdings<V>;
    // The names of the kinds holding anything of this conversation's, held by it or about it.
    readonly traces: (conversationId: string) => readonly string[];
    // Takes everything held by or about these conversations out of every index and share, and answers the `dropped`
    // calls owed, for the caller to make once the actors themselves are gone.
    readonly release: (conversationIds: ReadonlySet<string>) => readonly (() => void)[];
}

// Where one item is filed: the conversation holding it (none for the bucket's), and a second one it concerns.
interface Filing {
    readonly holder: string | undefined;
    readonly about: string | undefined;
}

interface Kind {
    readonly name: string;
    readonly index: Map<string, Filing>;
    readonly dropped: ((value: unknown) => void) | undefined;
}

const shelf = <K, V>(map: Map<K, Map<string, V>>, key: K): Map<string, V> => {
    const existing = map.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const fresh = new Map<string, V>();
    map.set(key, fresh);
    return fresh;
};

const concerns = (filing: Filing, conversationIds: ReadonlySet<string>): boolean =>
    (filing.holder !== undefined && conversationIds.has(filing.holder)) || (filing.about !== undefined && conversationIds.has(filing.about));

// `shareOf` lends a conversation's share, making its actor only when asked to.
export const createHoldingsIndex = (shareOf: (holder: string, create: boolean) => Share | undefined): HoldingsIndex => {
    const kinds = new Map<Holding<never>, Kind>();
    const bucket: Share = new Map();

    const kindOf = <V>(declared: Holding<V>): Kind => {
        const existing = kinds.get(declared);
        if (existing !== undefined) {
            return existing;
        }
        const { dropped } = declared;
        // The one place a stored value is read back as the kind it was declared with.
        const fresh: Kind = { name: declared.name, index: new Map(), dropped: dropped === undefined ? undefined : (value) => dropped(value as V) };
        kinds.set(declared, fresh);
        return fresh;
    };

    // The map an item filed under `holder` lives in; undefined for a holder with no actor, unless asked to make one.
    const placeOf = (declared: Holding<never>, holder: string | undefined, create: boolean): Map<string, unknown> | undefined => {
        if (holder === undefined) {
            return create ? shelf(bucket, declared) : bucket.get(declared);
        }
        const share = shareOf(holder, create);
        return create && share !== undefined ? shelf(share, declared) : share?.get(declared);
    };

    // Unfiles one item and answers it, or undefined when nothing was filed under the id.
    const unfile = (declared: Holding<never>, kind: Kind, id: string): { readonly value: unknown } | undefined => {
        const filing = kind.index.get(id);
        if (filing === undefined) {
            return undefined;
        }
        kind.index.delete(id);
        const place = placeOf(declared, filing.holder, false);
        const value = place?.get(id);
        place?.delete(id);
        return { value };
    };

    const accessors = new Map<Holding<never>, Holdings<unknown>>();
    const accessorOf = <V>(declared: Holding<V>): Holdings<V> => {
        const kind = kindOf(declared);
        const read = (id: string): V | undefined => placeOf(declared, kind.index.get(id)?.holder, false)?.get(id) as V | undefined;
        return {
            get: read,
            has: (id) => kind.index.has(id),
            holder: (id) => kind.index.get(id)?.holder,
            of: (conversationId) => [...(placeOf(declared, conversationId, false)?.values() ?? [])] as V[],
            entries: () => [...kind.index.keys()].map((id) => [id, read(id) as V] as const),
            hold: (holder, id, value, about) => {
                // Moving to another holder refiles it at the end, as a first hold would.
                if (kind.index.get(id)?.holder !== holder) {
                    unfile(declared, kind, id);
                }
                kind.index.set(id, { holder, about });
                placeOf(declared, holder, true)?.set(id, value);
            },
            drop: (id) => unfile(declared, kind, id) !== undefined,
            clear: () => {
                for (const id of kind.index.keys()) {
                    unfile(declared, kind, id);
                }
            },
        };
    };
    // One accessor per kind, since doors on a frame's path ask for theirs on every frame.
    const holdings = <V>(declared: Holding<V>): Holdings<V> => {
        const existing = accessors.get(declared) as Holdings<V> | undefined;
        if (existing !== undefined) {
            return existing;
        }
        const fresh = accessorOf(declared);
        accessors.set(declared, fresh as Holdings<unknown>);
        return fresh;
    };

    return {
        holdings,
        traces: (conversationId) => {
            const one = new Set([conversationId]);
            return [...kinds.values()].filter((kind) => [...kind.index.values()].some((filing) => concerns(filing, one))).map((kind) => kind.name);
        },
        release: (conversationIds) => {
            const owed: (() => void)[] = [];
            for (const [declared, kind] of kinds) {
                const { dropped } = kind;
                // Deleting the entry being visited is safe under Map iteration.
                for (const [id, filing] of kind.index) {
                    const taken = concerns(filing, conversationIds) ? unfile(declared, kind, id) : undefined;
                    if (taken !== undefined && dropped !== undefined) {
                        owed.push(() => dropped(taken.value));
                    }
                }
            }
            return owed;
        },
    };
};

/* ---- the conversation's run ---- */

// How long a finished run stays attachable: a reconnect retries within seconds, a minute covers its whole ladder.
export const RUN_RETAINED_MS = 60_000;

// The one entry of an attach stream past its head: a change to the rows, or a fact about the turn.
export type AttachEntry = Extract<AttachFrame, { kind: "patch" | "fact" }>;
export type AttachHead = Extract<AttachFrame, { kind: "attached" }>;

// One follower of a run: its head, what lands after it, and the way to end its reading from outside.
export interface AttachedRun {
    readonly head: AttachHead;
    readonly entries: AsyncGenerator<AttachEntry>;
    readonly cut: (error: Error) => void;
}

// A conversation's detached run (agent/run/turn/turn-runs.ts), as whoever holds only the conversation reads it.
export interface LiveRun {
    readonly id: string;
    readonly startedAt: number;
    readonly done: boolean;
    // Done and on the record (or its write over, landed or not): only then do its streams end. Absent on a stand-in.
    readonly onRecord?: boolean;
    // Turned away at the door, or called back unsent, before anything ran: its words handed back rather than recorded.
    readonly ranNothing: boolean;
    // Every message said into it, as the queue would keep it: what a turn no model read gives back (carried-words.ts).
    // Absent on a stand-in.
    readonly said?: Omit<QueuedItem, "revision">[];
    // Whether the door refused it, so what a person said into it goes back to the queue. Absent on a stand-in.
    readonly handsBack?: boolean;
    // Whose words set it going (schemas/speaker.ts), for whoever asks to stop it (home/home-role.ts stopRefusal).
    readonly speaker?: TurnSpeaker | undefined;
    // The transcript as it stands, live.
    readonly rows: readonly TranscriptRow[];
    // Finished, and past RUN_RETAINED_MS.
    readonly expired: (now: number) => boolean;
    readonly metrics: () => { readonly rows: number; readonly followers: number };
    readonly push: (event: AgentEvent) => void;
    // A row the daemon writes on the turn's behalf.
    readonly note: (row: TranscriptRow) => void;
    // Ends its turn wherever it has got to: from the instant the run is claimed, before the turn has begun and lent the
    // actor an abort of its own (ConversationActors.abort). Absent on a stand-in.
    readonly cancel?: () => void;
    // Whether its first request has left for the provider, and the way to call it back until then. Absent on a stand-in.
    readonly departure?: Departure;
    // Resolves once the run has fully unwound.
    readonly waitUntilFinished: () => Promise<void>;
    // `signal` is the follower's connection: its abort lets the follower go.
    readonly attach: (fellBehind: () => Error, signal?: AbortSignal) => AttachedRun;
    // Raw frames from this instant on.
    readonly frames: () => AsyncGenerator<AgentEvent>;
    // Settles once the words it opens on are on disk with its claim, and rejects where that write failed: until then its
    // sender still has the only copy. Absent on a stand-in, and before it is claimed.
    stored?: Promise<unknown> | undefined;
    // False for a run started through the unjournalled door on purpose (a loop's iteration, whose loop keeps its own
    // books and starts the next one after a restart); absent or true for one the turn journal is meant to hold.
    readonly journalled?: boolean;
}

// Held by its conversation under the conversation's own id: one run at a time, the newest replacing the last.
export const RUNS: Holding<LiveRun> = { name: "turn runs" };

/**
 * Takes the conversation for `run` from this instant, ahead of all its turn awaits before its own `begin` (its record
 * opened, what it runs on decided, its preflight passed), so of two starts in one moment the second is told `busy` and
 * the card reads the turn as on its way; else names why it may not. `words`: what the run is to deliver, on disk until its
 * turn is (decide/outgoing-decide.ts).
 */
export const claimRun = (
    actors: Pick<ConversationActors, "holdings" | "send">,
    conversationId: string,
    run: LiveRun,
    words: Pick<Extract<ConversationEvent, { kind: "claim" }>, "words" | "opening"> = {},
): ClaimOutcome => {
    const claim = actors.send(conversationId, { kind: "claim", run: run.id, ...words });
    if (claim.reply === "claimed") {
        run.stored = claim.settled;
        actors.holdings(RUNS).hold(conversationId, conversationId, run);
    }
    return claim.reply;
};

/**
 * The run is over with no turn stored for its words, and none of them on their way back to the queue: nothing keeps them on
 * disk any more. Answers once they are off it.
 */
export const wordsOver = async (actors: Pick<ConversationActors, "send" | "state">, conversationId: string, run: LiveRun): Promise<void> => {
    // Disposed under its run, as `freeRun` below.
    if (actors.state(conversationId) !== undefined) {
        await actors.send(conversationId, { kind: "words-over", run: run.id }).settled;
    }
};

/** The run has unwound: its conversation is free. One disposed under its run has nothing to free, and a send would make it an actor again. */
export const freeRun = (actors: Pick<ConversationActors, "send" | "state">, conversationId: string, run: LiveRun): void => {
    if (actors.state(conversationId) !== undefined) {
        actors.send(conversationId, { kind: "run-ended", run: run.id });
    }
};

// Who hears that words were said into a conversation's live turn: a parked `wait` in that turn, which hands the turn back
// since a runtime reads steered words only between tool calls. Held by the conversation, under an id of the listener's.
export const STEER_HEARD: Holding<() => void> = { name: "steer listeners" };

/** What waits for a rewind or a retire to let the conversation go (ConversationActors.untilLetGo), which its dispose does too. */
export const LET_GO_WAITS: Holding<() => void> = { name: "waits for a lease", dropped: (free) => free() };

let steerListeners = 0;

/** Calls `heard` each time words are said into this conversation's live turn, until the stop it answers is called. */
export const whenSteered = (actors: Pick<HoldingsIndex, "holdings">, conversationId: string, heard: () => void): (() => void) => {
    steerListeners += 1;
    const id = `steer-${steerListeners}`;
    actors.holdings(STEER_HEARD).hold(conversationId, id, heard);
    return () => {
        actors.holdings(STEER_HEARD).drop(id);
    };
};

/** Whether anything in this conversation's live turn is parked listening for steered words, which would hand it back. */
export const steerHeard = (actors: Pick<HoldingsIndex, "holdings">, conversationId: string): boolean =>
    actors.holdings(STEER_HEARD).of(conversationId).length > 0;

// Every run held, less the ones past retention, which are dropped as they are found.
const retained = (actors: Pick<HoldingsIndex, "holdings">): readonly (readonly [string, LiveRun])[] => {
    const runs = actors.holdings(RUNS);
    const now = Date.now();
    const kept: (readonly [string, LiveRun])[] = [];
    for (const [conversationId, run] of runs.entries()) {
        if (run.expired(now)) {
            runs.drop(conversationId);
        } else {
            kept.push([conversationId, run]);
        }
    }
    return kept;
};

// The conversation's run, live or finished within retention; undefined means nothing to attach to.
export const turnRunOf = (actors: Pick<HoldingsIndex, "holdings">, conversationId: string): LiveRun | undefined => {
    const runs = actors.holdings(RUNS);
    const run = runs.get(conversationId);
    if (run?.expired(Date.now()) === true) {
        runs.drop(conversationId);
        return undefined;
    }
    return run;
};

// A notice row in a conversation's running turn, for a part of the sandbox below the turn's layer that has something to
// say in it (the browser's recordings, browser/media/agent-recording.ts); nothing when no turn runs.
export const turnNotice =
    (actors: Pick<HoldingsIndex, "holdings">) =>
    (conversationId: string, text: string): void =>
        turnRunOf(actors, conversationId)?.note({ role: "notice", text });

// The conversation's run while it is live; undefined once it has settled, however recently.
export const liveRunOf = (actors: Pick<HoldingsIndex, "holdings">, conversationId: string): LiveRun | undefined => {
    const run = turnRunOf(actors, conversationId);
    return run === undefined || run.done ? undefined : run;
};

/** Waits for a claimed run's turn to begin, or to end without one; answers at once where no turn is starting. */
export const turnBegun = async (actors: Pick<ConversationActors, "holdings" | "observe" | "state">, conversationId: string): Promise<void> => {
    const run = liveRunOf(actors, conversationId);
    if (run === undefined || actors.state(conversationId)?.phase.kind !== "starting") {
        return;
    }
    const { promise: begun, resolve } = Promise.withResolvers<void>();
    const unobserve = actors.observe((id, _event, _before, after) => {
        if (id === conversationId && after.phase.kind !== "starting") {
            resolve();
        }
    });
    await Promise.race([begun, run.waitUntilFinished()]).finally(unobserve);
};

// The one conversation with a live run, when exactly one exists. Two are an honest "don't know": guessing would park a
// card in the wrong conversation.
export const soleLiveConversation = (actors: Pick<HoldingsIndex, "holdings">): string | undefined => {
    const live = retained(actors).filter(([, run]) => !run.done);
    return live.length === 1 ? live[0]?.[0] : undefined;
};

// Every conversation with a turn still running, with when it started; the full set, for readers comparing it against a
// second record of the same fact (journal, fleet registry).
export const liveTurnConversations = (
    actors: Pick<HoldingsIndex, "holdings">,
): readonly { readonly conversationId: string; readonly startedAt: number; readonly journalled: boolean }[] =>
    retained(actors)
        .filter(([, run]) => !run.done)
        .map(([conversationId, run]) => ({ conversationId, startedAt: run.startedAt, journalled: run.journalled !== false }));

export const turnRunMetrics = (actors: Pick<HoldingsIndex, "holdings">): Readonly<Record<string, number>> => {
    const runs = retained(actors);
    const held = runs.map(([, run]) => run.metrics());
    const live = runs.filter(([, run]) => !run.done).length;
    return {
        runs: runs.length,
        live,
        retained: runs.length - live,
        rows: held.reduce((total, metrics) => total + metrics.rows, 0),
        followers: held.reduce((total, metrics) => total + metrics.followers, 0),
    };
};

/* A TURN ON ITS WAY: one the sandbox has committed to starting on a conversation by itself, from the instant it does
   until that turn's run is claimed (the actor's `starting` phase). Every mover that carries a conversation on clears its
   own reason first (the watch that fired, the held turn's booking, the memory hold, the child's turn that ended) and only
   several awaits later is the turn it starts claimed: the wake is journalled and admitted, the queue read. Each of those
   gaps used to reach the roster as a card at rest with nothing carrying it on: a parent idle beside a child whose turn
   had just failed or clashed read as a stop nobody supervises (sandbox-contract agent-lanes.ts callsOwner), and its
   card flew into Attention for the ~100ms until the child's report woke it, then back (reproduced 2026-10-29). Each
   mover now takes a mark here before it clears its reason and gives it back once the turn is under way or will not
   come, and the card reads `resuming` while one is held (conversation-status.ts), which every surface files in Active.
   A begin takes every mark its conversation holds: a turn under way is the answer to all of them.
   A turn that opens on words said to the conversation (expectWords) is on its way only while those words would go out:
   behind a Stop, a cancel or a spent allowance they wait in the queue, so a mark for them counts for nothing there, or
   each child ending under a parent out of allowance flew its card out of Attention and straight back. A mover that lets
   such a hold go itself marks the turn outright (expectTurn). */

interface TurnComing {
    readonly why: string;
    // Whose words the turn opens on, where it opens on words a hold would keep waiting.
    readonly voice?: QueuedItem["voice"];
}

// Held by the conversation the turn is for; `about` is a second conversation the mark concerns (the child whose report
// it is), whose dispose takes it too.
const TURNS_COMING: Holding<TurnComing> = { name: "turns on their way" };

// Each mark its own id, so giving one back never takes another's, however alike their reasons.
let marks = 0;

type Coming = Pick<ConversationActors, "holdings" | "state" | "queued" | "archived">;
type Actors = Coming & Pick<ConversationActors, "send">;

const mark = (actors: Actors, conversationId: string, coming: TurnComing, about?: string): (() => void) => {
    marks += 1;
    const id = `${coming.why}#${marks}`;
    const held = actors.holdings(TURNS_COMING);
    held.hold(conversationId, id, coming, about);
    return () => {
        if (held.drop(id) && !turnComing(actors, conversationId)) {
            actors.send(conversationId, { kind: "turn-not-coming" });
        }
    };
};

/**
 * Marks a turn on its way to `conversationId`, `why` naming the mover for whoever lists what a conversation holds;
 * answers what gives the mark back, which is nothing once a begin or an earlier call took it. Given back with no turn
 * begun and no other mark left, the card at rest is told again, since a window may have drawn it `resuming` meanwhile.
 */
export const expectTurn = (actors: Actors, conversationId: string, why: string, about?: string): (() => void) =>
    mark(actors, conversationId, { why }, about);

/** The same for a turn that opens on words in this voice, which counts only while nothing would keep them waiting. */
export const expectWords = (actors: Actors, conversationId: string, why: string, voice: QueuedItem["voice"], about?: string): (() => void) =>
    mark(actors, conversationId, { why, voice }, about);

/** Whether the sandbox has a turn on its way to this conversation that has not begun yet. */
export const turnComing = (actors: Coming, conversationId: string): boolean =>
    actors.holdings(TURNS_COMING).of(conversationId).some(({ voice }) => voice === undefined || !keepsWaiting(actors, conversationId, voice));

/** Runs `carry` under a mark of a turn on its way to `conversationId`, given back however it ends. */
export const carryingOn = async <T>(actors: Actors, conversationId: string, why: string, carry: () => Promise<T>): Promise<T> => {
    const arrived = expectTurn(actors, conversationId, why);
    try {
        return await carry();
    } finally {
        arrived();
    }
};

/** The actors' own listener: a turn that begins is the turn every mark on its conversation waited for. */
export const turnsArrive =
    (holdings: Pick<HoldingsIndex, "holdings">): ConversationObserver =>
    (conversationId, event, before, after) => {
        if (event.kind !== "begin" || before.phase.kind === "running" || after.phase.kind !== "running") {
            return;
        }
        const held = holdings.holdings(TURNS_COMING);
        for (const [id] of held.entries()) {
            if (held.holder(id) === conversationId) {
                held.drop(id);
            }
        }
    };
