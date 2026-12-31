// WHAT HOLDING AN AGENT NEEDS TO KNOW OF THE PROGRAM IT RUNS. Everything about keeping one alive and finding it again is
// the same for all of them (held-run.ts, held-attach.ts); how it talks is its own, and said here: one `HeldEngine` per
// runtime, on that runtime's adapter (agent/providers/adapter.ts).
//
// The daemon that goes on with an agent opens the runtime's own client as usual and hands it a stand-in process. The
// agent's output is played to it from the first byte, through `HeldLines`, which sits between the two and keeps from each
// what only the other's earlier self had to hear. Claude Code's are takeover-lines.ts; a program that numbers its requests
// and names their methods has request-lines.ts to build on.

import type { Held, HeldDeps, HeldFacts } from "./held.js";
import type { TakeUpSession } from "./held-attach.js";

export interface TakeoverPorts {
    /** To this daemon's client, as if the agent had just said it. */
    readonly toClient: (bytes: Buffer) => void;
    /** To the agent, as if this daemon's client had said it. */
    readonly toAgent: (bytes: Buffer) => void;
    /** The output the agent had made when this daemon arrived: what lies before it is played, what follows is live. */
    readonly said: number;
}

/** What passes between a running agent and a client that did not start it. */
export interface HeldLines {
    /** One line the agent said, ending at `end`. */
    fromAgent(line: Buffer, end: number): void;
    /** One line the client says: what of it goes to the agent, undefined for nothing. */
    fromClient(line: string): Buffer | undefined;
    /** The bytes handed over so far, an unfinished line's included. */
    reached(position: number): void;
    /** Everything up to `end` has been folded and drawn. */
    done(end: number): void;
    /** Whoever reads the messages has waited a while for the next one: whatever was handed over has been handled, or went no further. */
    starved(): void;
    /** Nothing of the past is left to settle. */
    readonly settled: boolean;
    /** Resolves once nothing the agent said is held back: its end is told after its last word. */
    readonly passed?: () => Promise<void>;
}

/** What the logs say an agent had been told and had said. */
export interface HeldPast {
    /** How many of the messages said into its turn it had been told, the prompt not counted. */
    readonly steered: number;
    /** Those this daemon's client has to be told again, whose own requests they were and which stands where it stood only then. */
    readonly again?: readonly string[];
    /** The secret its hooks show at the daemon's gate, for a program whose hooks carry one. */
    readonly hookKey?: string;
    /** The tool servers a loader added to the session as it ran. */
    readonly added?: readonly string[];
    readonly lines: (ports: TakeoverPorts) => HeldLines;
}

export interface HeldLogs {
    readonly input: string;
    readonly output: Buffer;
    readonly notes: readonly unknown[];
    readonly ended: boolean;
}

/** What holds a turn whose agent is a session on a server that was there before it, and stays after it. */
export interface HeldOnServer extends Held {
    /** What the turn knows of itself; only a turn that said so is held. */
    readonly prepare: (facts: HeldFacts) => void;
}

/** How a program is held that is one server for all of its turns: the server on its own, and each turn by its session there. */
export interface HeldSessions {
    readonly hold: (deps: HeldDeps & { readonly logs: string }) => HeldOnServer;
    /** `held` is one that `hold` made. */
    readonly holds: (held: Held | undefined) => held is HeldOnServer;
    /** As `takeUpHeld` does for an agent of the turn's own (held-attach.ts); undefined for a cut turn that was not held. */
    readonly takeUp: TakeUpSession;
}

export interface HeldEngine {
    /** What the log calls it. */
    readonly name: string;
    /** The program this daemon would start, by its package and version: what is said to an agent has to be in its words. */
    readonly now: () => Promise<string | undefined>;
    /**
     * A line of the client's that says something to the model: how many of the messages `waiting` to be said it says, the
     * first of them first. Undefined for every other line. The first such line of an agent is its prompt.
     */
    readonly says: (line: string, waiting: readonly string[]) => number | undefined;
    /** Whether a line of the client's answers something the agent asked in its stream, for a loop that draws the question itself. */
    readonly answers?: (line: string) => boolean;
    /** Its agents reach the daemon's door through a relay (relay/door-relay-server.ts), so their calls and hooks wait for a daemon. */
    readonly relays?: true;
    /** What the terminal its commands run in is named after, where that is not the id the conversation keeps its session by. */
    readonly terminalKey?: (sessionId: string) => string;
    /**
     * Reads the logs of an agent this daemon may go on with, and the notes its loop kept (held-run.ts note); answers why it
     * cannot be gone on with, in words for the log. `ended`: the agent is gone, so what it said is all there is.
     */
    readonly past: (logs: HeldLogs) => HeldPast | { readonly not: string };
    /** Set where a turn has no process of its own to hold. Only `name` and `now` are read of the rest. */
    readonly sessions?: HeldSessions;
}
