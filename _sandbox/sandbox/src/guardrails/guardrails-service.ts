import { isDeepStrictEqual } from "node:util";
import { type GuardrailQuery, resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { GuardrailDecision, Guardrails, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import { GUARDRAILS_UNREADABLE, type GuardrailsState, type GuardrailsStore } from "./guardrails-store.js";

/* WHAT A GATE DOES WHERE IT WOULD STOP FOR A PERSON (docs/architecture/guardrails.md).

   Every gate asks `rule(useCase, { item, legacy, tainted, risky, amountUsd })` and gets back allow, queue, ask or never
   with where that came from (the owner's item, use case or posture, the payment cap, a stricter legacy setting, or
   outside content), resolved by the contract's policy/guardrails/resolve.ts. The floor is not here: the hard rule, steps only a
   person can do and a credential gated to a named approver are each gate's own, checked before it asks this. An
   organisation's pins are read into the document itself (`pins`, compliance/org-pins.ts): a pinned use case answers no
   looser than the organisation set it, whatever the owner's file says. The per-conversation answers a person gives
   (`proceed`, "Allow everything in this conversation") also stay the gate's, on top.

   Answered from a snapshot, so a gate deciding inside a hot path never waits on a file: read once as the service is
   built, replaced by every write through it, and read again once a minute and whenever a route or a turn asks.
   Until the first read lands, `rule` answers from the stricter reading (Secure, no overrides); `resolve` waits for it.

   Only the owner's routes write the document (through `update`), but the auth root is reachable to an agent running as
   root. So the service holds the document it took in (the file as the daemon started, then each write through it), and
   a later read that finds the file otherwise (edited, emptied, deleted) is not taken in: the service keeps answering from
   what it holds, writes it back, and says so (`onDrift`). What it cannot hold is a file changed before the daemon starts:
   a deleted one then reads as Comfort, the default. */

export interface GuardrailsService {
    // The rule now, from the snapshot: for a gate that cannot wait.
    readonly rule: (useCase: GuardrailUseCase, query?: GuardrailQuery) => GuardrailDecision;
    // The same answer once the owner's document has been read at least once: for a gate that can await.
    readonly resolve: (useCase: GuardrailUseCase, query?: GuardrailQuery) => Promise<GuardrailDecision>;
    // A fresh read of the owner's document, for the routes; refreshes the snapshot too.
    readonly read: () => Promise<GuardrailsState>;
    // The owner's change, checked against the schema and written; the snapshot follows before this answers.
    readonly update: (change: (current: Guardrails) => Guardrails) => Promise<GuardrailsState>;
    // Why a change would undo what the sandbox's organisation pinned, said to the person making it; undefined to take it.
    readonly refusal: (change: (current: Guardrails) => Guardrails) => Promise<string | undefined>;
    // Hears every change written through `update`, after the snapshot holds it.
    readonly onSet: (listener: () => void) => () => void;
}

// How old the snapshot may be before a `rule` asks for a fresh read in the background.
const STALE_MS = 60_000;

// An organisation's pins over the document (compliance/org-pins.ts guardrailsPins): what the daemon acts on, and why a
// change that would undo one is refused. A personal sandbox has none.
export interface GuardrailsPins {
    readonly pin: (stored: Guardrails) => Promise<Guardrails>;
    readonly refusal: (next: Guardrails) => Promise<string | undefined>;
}

const NO_PINS: GuardrailsPins = { pin: async (stored) => stored, refusal: async () => undefined };

export interface GuardrailsServiceDeps {
    readonly store: GuardrailsStore;
    readonly clock?: () => number;
    readonly pins?: GuardrailsPins;
    // Told when a read found the file changed behind the service's back, with what it found; the held document was
    // written back over it.
    readonly onDrift?: (found: GuardrailsState) => void;
}

// The stored document as the service took it in (before the pins): the first readable read, then each write through
// `write`. `writes` counts the writes landed: a read that began before one neither replaces the snapshot the write left
// nor answers a read asked after it, and is not judged against what is held while a write is still landing.
const createHeld = (store: GuardrailsStore, onDrift: GuardrailsServiceDeps["onDrift"]) => {
    let held: Guardrails | undefined;
    let writes = 0;
    let writing = 0;
    const settled = (startedAt: number): boolean => writes === startedAt && writing === 0;
    return {
        writes: (): number => writes,
        // What a read found, or what is held where the file was changed behind the service's back (written back over it).
        takeIn: async (state: GuardrailsState, startedAt: number): Promise<GuardrailsState> => {
            if (held === undefined) {
                held = state.unreadable ? undefined : state.guardrails;
                return state;
            }
            if ((!state.unreadable && isDeepStrictEqual(state.guardrails, held)) || !settled(startedAt)) {
                return state;
            }
            const restored = held;
            onDrift?.(state);
            // Checked again in the file's queue: an owner's write that got there first is not undone.
            await store.update((current) => (settled(startedAt) ? restored : current));
            return { guardrails: restored, unreadable: false };
        },
        write: async (change: (current: Guardrails) => Guardrails): Promise<Guardrails> => {
            writing += 1;
            try {
                held = await store.update(change);
                writes += 1;
                return held;
            } finally {
                writing -= 1;
            }
        },
    };
};

export const createGuardrailsService = ({ store, clock = Date.now, pins = NO_PINS, onDrift }: GuardrailsServiceDeps): GuardrailsService => {
    const pinned = async (state: GuardrailsState): Promise<GuardrailsState> => ({ ...state, guardrails: await pins.pin(state.guardrails) });
    const held = createHeld(store, onDrift);
    let known: GuardrailsState | undefined;
    let readAt = Number.NEGATIVE_INFINITY;
    let reading: { readonly promise: Promise<GuardrailsState>; readonly writes: number } | undefined;
    const listeners = new Set<() => void>();
    const refresh = (): Promise<GuardrailsState> => {
        readAt = clock();
        if (reading !== undefined && reading.writes === held.writes()) {
            return reading.promise;
        }
        const startedAt = held.writes();
        const promise = store
            .get()
            .then((state) => held.takeIn(state, startedAt))
            .then(pinned)
            .then((state) => {
                if (held.writes() === startedAt) {
                    known = state;
                }
                return state;
            })
            .finally(() => {
                if (reading?.promise === promise) {
                    reading = undefined;
                }
            });
        reading = { promise, writes: startedAt };
        return promise;
    };
    const current = (): Guardrails => {
        if (clock() - readAt > STALE_MS) {
            // allow(silent-catch): a read that fails keeps the last snapshot; the next rule after a minute reads again.
            refresh().catch(() => undefined);
        }
        return (known ?? { guardrails: GUARDRAILS_UNREADABLE }).guardrails;
    };
    // The first read starts with the service, so the snapshot is there before any turn asks.
    // allow(silent-catch): an unreadable store keeps the stricter reading; `read` and `resolve` surface the failure.
    refresh().catch(() => undefined);
    return {
        rule: (useCase, query) => resolveGuardrail(current(), useCase, query),
        resolve: async (useCase, query) => {
            if (known === undefined) {
                await refresh();
            }
            return resolveGuardrail(current(), useCase, query);
        },
        read: refresh,
        update: async (change) => {
            const written = await held.write(change);
            const mine = held.writes();
            const state = await pinned({ guardrails: written, unreadable: false });
            // A later write that landed while this one was being pinned keeps the snapshot it left.
            if (held.writes() === mine) {
                known = state;
                readAt = clock();
            }
            for (const listener of listeners) {
                listener();
            }
            return state;
        },
        refusal: async (change) => pins.refusal(change((await refresh()).guardrails)),
        onSet: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
