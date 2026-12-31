import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type CommandGuard, consultWith, type CommandWhere, type GuardOutcome, type GuardSubject } from "../../guard/command-guard.js";
import type { TurnTaint } from "../../guard/turn-taint.js";
import type { Approval, CallAsk } from "../../agent/person/person.js";
import type { GateHooks } from "./policy-gate-server.js";
import type { InProcessServer } from "../../agent/tools/turn-mounts.js";

// The late half of a daemon tool served over the door (daemon-servers.ts). The tool is built when the turn is planned, but
// what it needs of the running turn exists only once the runtime's loop runs: the stream its cards' frames go into, the
// watchdog a card must hold while a person answers, and the command gate (and taint bit) the loop mints. The relay is
// made at plan time, handed to the tools then, and attached by the loop when it starts; whatever a tool did before that
// waits here rather than being lost.

// What a loop hands the relay once it runs. Every field is optional: a loop attaches what it has.
export interface RelaySink {
    // Where the turn's frames go: the loop's own queue, so a question card lands in the stream the client reads.
    readonly push?: (event: AgentEvent) => void;
    // The loop's watchdog hold (turn-watchdog.ts): taken while a daemon tool runs, so a card open on a person, or a
    // child the agent waits on, is not read as a silent turn.
    readonly hold?: () => () => void;
    // The gate and taint bit the loop minted (vendor-gate.ts): what a script's run is consulted against, and what a
    // result that brought the outside in marks.
    readonly guard?: { readonly gate: CommandGuard; readonly taint: TurnTaint };
    // Puts a script the gate let through to the person, on a turn in `default` mode whose loop has no other moment to ask
    // about it (runtimes/cursor/cursor-tools.ts); not asked where the gate's own card already was.
    readonly approve?: (ask: CallAsk) => Promise<Approval>;
    // What a loop whose own hooks call the door's gate server adds to it (policy-gate-server.ts): the key its hook
    // configuration carries, its rewrite of what the rules let through, its record of each answer.
    readonly gateHooks?: GateHooks;
    // Resolves once what this turn drew is on disk, where its agent outlives the daemon (agent/run/held): asked before a
    // tool's answer goes out, so no daemon after this one shows again what the answer was about.
    readonly written?: () => Promise<void>;
}

export interface TurnRelay {
    // Tool side: a frame for the turn's stream; buffered until a loop attaches its push.
    readonly push: (event: AgentEvent) => void;
    // Tool side: holds the turn's watchdog until the returned release; taken on the loop's watchdog the moment one
    // attaches, if the tool started first. The release counts once.
    readonly hold: () => () => void;
    // Tool side: outside content entered the turn. Applied to the loop's taint bit; remembered until one attaches, so a
    // mark can only arrive late, never be dropped.
    readonly mark: (source: string) => void;
    // Tool side: the loop's gate, or undefined while none is attached.
    readonly guard: () => RelaySink["guard"];
    // Tool side: the loop's gate hooks, or undefined while none are attached.
    readonly gateHooks: () => GateHooks | undefined;
    // Tool side: consults the loop's gate about a program, holding the watchdog while a card waits, its frames into the
    // stream. Refuses when no gate is attached: a program nothing can check does not run.
    readonly consult: (program: string, subject: GuardSubject, where?: CommandWhere) => Promise<GuardOutcome>;
    // Loop side: attaches what the loop has; returns the detach, which takes back exactly what it attached. Frames and
    // marks that arrived before flow to it at once.
    readonly attach: (sink: RelaySink) => () => void;
    // Runs `then` once a loop has attached its gate, or now where one has.
    readonly whenGuarded: (then: () => void) => void;
    // Tool side: the loop's `written`.
    readonly written: () => Promise<void>;
}

// The most frames held for a loop that has not attached. A tool that pushes before the loop runs pushes a card and its
// resolution, not a stream; a relay no loop ever attaches to must not grow without bound.
const BUFFERED_FRAMES = 256;

export const UNGATED =
    "This turn's command gate is not running yet, so nothing could check this against your owner's safety policy and it was refused.";

// What is left of the loops' sinks once `sink` takes back exactly what it attached: a field a later loop replaced stays.
const stillAttached = (loop: RelaySink, sink: RelaySink): RelaySink =>
    // SAFETY: a subset of a sink's own entries, every one of them optional.
    Object.fromEntries(Object.entries(loop).filter(([field, value]) => sink[field as keyof RelaySink] !== value)) as RelaySink;

export const createTurnRelay = (): TurnRelay => {
    const frames: AgentEvent[] = [];
    const marks: string[] = [];
    const awaitingGuard: (() => void)[] = [];
    // What the loops attached now hand over, the last one's of each kind.
    let loop: RelaySink = {};
    // Holds open now, each with the loop-side release it took, if a loop's watchdog was there to take one.
    const open = new Set<{ taken: (() => void) | undefined }>();
    const relay: TurnRelay = {
        whenGuarded: (then) => {
            if (loop.guard === undefined) {
                awaitingGuard.push(then);
            } else {
                then();
            }
        },
        written: async () => loop.written?.(),
        push: (event) => {
            if (loop.push !== undefined) {
                loop.push(event);
                return;
            }
            if (frames.length < BUFFERED_FRAMES) {
                frames.push(event);
            }
        },
        hold: () => {
            const entry = { taken: loop.hold?.() };
            open.add(entry);
            return () => {
                if (!open.delete(entry)) {
                    return;
                }
                entry.taken?.();
            };
        },
        mark: (source) => {
            if (loop.guard !== undefined) {
                loop.guard.taint.mark(source);
                return;
            }
            marks.push(source);
        },
        guard: () => loop.guard,
        gateHooks: () => loop.gateHooks,
        consult: async (program, subject, where) => {
            const { guard, approve } = loop;
            if (guard === undefined) {
                return { allow: false, reason: UNGATED };
            }
            const release = relay.hold();
            let asked = false;
            const raise = (event: AgentEvent): void => {
                asked ||= event.kind === "permission";
                relay.push(event);
            };
            try {
                const outcome = await consultWith(guard.gate, program, subject, raise, where);
                if (!outcome.allow || asked || approve === undefined) {
                    return outcome;
                }
                const { toolName, displayName, noun, language } = subject;
                const answer = await approve({ toolName, displayName, title: `Run this ${noun}?`, program: { text: program, language } });
                return answer.allow ? outcome : answer;
            } finally {
                release();
            }
        },
        attach: (sink) => {
            loop = { ...loop, ...sink };
            if (sink.push !== undefined) {
                for (const frame of frames.splice(0)) {
                    sink.push(frame);
                }
            }
            if (sink.guard !== undefined) {
                for (const source of marks.splice(0)) {
                    sink.guard.taint.mark(source);
                }
                for (const then of awaitingGuard.splice(0)) {
                    then();
                }
            }
            for (const entry of open) {
                entry.taken ??= sink.hold?.();
            }
            return () => {
                if (sink.hold !== undefined && loop.hold === sink.hold) {
                    // The loop is gone; what it held for the daemon's tools goes with it.
                    for (const entry of open) {
                        entry.taken?.();
                        entry.taken = undefined;
                    }
                }
                loop = stillAttached(loop, sink);
            };
        },
    };
    return relay;
};

/**
 * A door server whose every call holds the turn's watchdog for as long as it runs: the turn is waiting on the daemon (a
 * card open on a person, a child it supervises), not on its vendor, and silence then is not a hang.
 */
export const heldDoor = (server: InProcessServer, relay: Pick<TurnRelay, "hold" | "written">): InProcessServer => ({
    handle: async (message, signal) => {
        if (message.method !== "tools/call") {
            return server.handle(message, signal);
        }
        const release = relay.hold();
        try {
            const answer = await server.handle(message, signal);
            await relay.written();
            return answer;
        } finally {
            release();
        }
    },
    close: server.close,
});
