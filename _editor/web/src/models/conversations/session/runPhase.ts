// One run's lifecycle in this window, as one value that only `advance` moves: opened here (its words still being
// composed, or sent and waiting on the daemon's ack), taken by the daemon (acknowledged, or attached to), ended by a
// person while still live, and settled.

// How a person ended a live run before it finished: Stop, or waving away the card it was parked on. The run is over
// from that press on, as far as anyone looking is concerned, though its stream only closes once the daemon has unwound
// it, which can take seconds (a tool being killed, a harness letting go).
export type TurnEnding = `stop` | `dismiss`;

// Everything a live run holds: the abort for its request or stream, and when it started (ms).
interface LiveRun {
    readonly controller: AbortController;
    readonly startedAt: number;
}

// Whose clock a running phase's `startedAt` was read on: absent, this browser's (it opened the run); `sandbox` for a
// run attached to, whose start is the daemon's own stamp. A count against it must use that clock (sandboxClock.ts).
interface StartClock {
    readonly clock?: `sandbox`;
}

// A live run a person has already ended, set by the first ending and kept through every later move until it settles.
interface Ended {
    readonly ending?: TurnEnding;
}

// What the sandbox has said of a run's request: `unheard`, nothing yet, its stream not open; `waiting`, nothing of the turn
// has left for its provider; `calledBack`, a stop took the whole turn back before anything did. Absent once it has left,
// and from a sandbox that never says.
export type Unsent = `unheard` | `waiting` | `calledBack`;

export type RunPhase =
    // Nothing live here; `accepted` is whether the daemon took the last run, which a late ending still reads.
    | { readonly kind: `idle`; readonly accepted: boolean }
    // Opened with its words still being composed (an errand): unknown to the daemon, so a Stop ends it here.
    | ({ readonly kind: `composing` } & LiveRun & Ended)
    // Its words have left and the daemon has not acknowledged them yet.
    | ({ readonly kind: `sending` } & LiveRun & Ended)
    // The daemon took it: acknowledged a send, or streamed a run at an attach; `run` is the name the daemon gave it.
    | ({ readonly kind: `running`; readonly run: string; readonly unsent?: Unsent | undefined } & LiveRun & StartClock & Ended);

export type RunEvent =
    | ({ readonly kind: `open`; readonly composing: boolean } & LiveRun)
    | { readonly kind: `composed` }
    | { readonly kind: `accepted`; readonly run: string }
    | ({ readonly kind: `attached`; readonly run: string } & LiveRun)
    | { readonly kind: `departed`; readonly unsent: Exclude<Unsent, `unheard`> | undefined }
    // A pick moved the turn while nothing of it had left: it goes on as this run.
    | { readonly kind: `moved`; readonly run: string }
    | { readonly kind: `ended`; readonly by: TurnEnding }
    | { readonly kind: `settled` };

export const IDLE: RunPhase = { kind: `idle`, accepted: false };

type Moves = { readonly [K in RunEvent["kind"]]: (phase: RunPhase, event: Extract<RunEvent, { kind: K }>) => RunPhase };

// Every move there is, one entry per event; a phase an event names no move from is left as it is.
const MOVES: Moves = {
    open: (phase, { composing, controller, startedAt }) =>
        phase.kind === `idle` ? { kind: composing ? `composing` : `sending`, controller, startedAt } : phase,
    composed: (phase) => (phase.kind === `composing` ? { ...phase, kind: `sending` } : phase),
    accepted: (phase, { run }) => (phase.kind === `sending` ? { ...phase, kind: `running`, run, unsent: `unheard` } : phase),
    attached: (phase, { controller, startedAt, run }) =>
        phase.kind === `idle` ? { kind: `running`, controller, startedAt, run, clock: `sandbox` } : phase,
    departed: (phase, { unsent }) => (phase.kind === `running` && phase.unsent !== unsent ? { ...phase, unsent } : phase),
    moved: (phase, { run }) => (phase.kind === `running` ? { ...phase, run, unsent: `waiting` } : phase),
    // The first ending is the one that happened: a Stop pressed after a card was waved away does not rename it.
    ended: (phase, { by }) => (phase.kind === `idle` || phase.ending !== undefined ? phase : { ...phase, ending: by }),
    settled: (phase) => (phase.kind === `idle` ? phase : { kind: `idle`, accepted: phase.kind === `running` }),
};

// The table is keyed by the event's own kind, so the entry read always takes the event it is handed.
export const advance = (phase: RunPhase, event: RunEvent): RunPhase =>
    (MOVES[event.kind] as (phase: RunPhase, event: RunEvent) => RunPhase)(phase, event);

// Whether the daemon took this run, or, once it settled, the last one.
export const accepted = (phase: RunPhase): boolean => (phase.kind === `idle` ? phase.accepted : phase.kind === `running`);

/** What the sandbox says of the live run's request; undefined for one that has left, or no run at all. */
export const departureOf = (phase: RunPhase): Unsent | undefined => (phase.kind === `running` ? phase.unsent : undefined);

// The standing each ending unwinds as, in the daemon's own words for it (conversation-status liveStatus): what every
// card, tab and chat line draws from the press until the run settles.
export const endingStanding = (ending: TurnEnding): `stopping` | `dismissing` => (ending === `stop` ? `stopping` : `dismissing`);

// How a person ended the live run, while it unwinds; undefined for a run nobody ended and once it has settled.
export const phaseEnding = (phase: RunPhase): TurnEnding | undefined => (phase.kind === `idle` ? undefined : phase.ending);
