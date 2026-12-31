import { mkdir } from "node:fs/promises";
import { within } from "@intentic/base/async";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import { type AgentReply, isParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OpenCodeEvent } from "@opencode/client";
import { type HeldDeps, type HeldFacts, HELD_RUNS, type Takeover } from "../../../agent/run/held/held.js";
import { HeldPosition, SETTLE_MS, type ToldSteers } from "../../../agent/run/held/held-position.js";
import { connectHolder, type HolderEvents, type HolderLink } from "../../../agent/run/held/holder-client.js";
import type { TurnSpec } from "../../../agent/providers/agent-request.js";
import type { ParkedCards } from "../../../conversations/actor/parked-cards.js";
import { opt } from "../../../opt.js";
import { workloadStamp } from "../../../seams/workload-stamp.js";
import { heldPaths, type HeldRecord, heldRoot, killIdentity, removeHeld, writeHeldRecord } from "../../../sessions/held-files.js";
import { BesideTape } from "./beside-tape.js";
import { HeldMessage, type TapeSink } from "./held-message.js";
import type { Tapped } from "./held-server.js";
import { sameIdentity } from "./server-record.js";
import { startTape, type Taped, TapeReader } from "./session-tape.js";
import { EMPTY_TURN, type PlanAnswer, type SentMessage, type TurnFile, writeTurnFile } from "./turn-file.js";

// ONE TURN WHOSE SESSION OUTLIVES THE DAEMON, on a server that does (held-server.ts). What a holder of the agent's own
// pipes is to other runtimes (agent/run/held/held-run.ts), a recording of the server's events is to this one
// (session-tape.ts): the turn reads them from there, its rows say how far into it they go (held-position.ts), and the
// daemon after this one runs the same loops over the same recording, draws nothing the rows hold, and goes on from there.

/** A cut turn's session, on the server an earlier daemon left (opencode.ts). */
export interface LeftSession {
    /** Its turn answers for it from here on. */
    readonly stands: () => void;
    /** Ends what the session is doing, and what it opened, since no turn goes on with it. Resolves once it has ended. */
    readonly end: () => Promise<void>;
}

export interface SessionTakeover extends Takeover {
    readonly record: HeldRecord;
    readonly turn: TurnFile;
    readonly reader: TapeReader;
    // What the tape held when this daemon came, and where the last of the session's own events in it ends.
    readonly past: readonly Taped[];
    readonly last: number;
    // The messages said into the turn that its session was told, by OpenCode's ids for them.
    readonly steers: ReadonlySet<string>;
    // The tape's holder, connected; hears `events` from the first byte that is not in `past`.
    readonly open: (events: HolderEvents) => HolderLink;
    readonly left: LeftSession;
}

interface HeldSessionDeps extends HeldDeps {
    // Where the tape and the turn's own file are kept.
    readonly logs: string;
}

/** The turn's session where it outlives the daemon, for the runner. */
export const heldSessionOf = ({ held }: Pick<TurnSpec, "held">): HeldSession | undefined => (held instanceof HeldSession ? held : undefined);

// How long the server gets to say the recording is connected.
const CONNECTED_MS = 10_000;

export class HeldSession extends HeldPosition<SessionTakeover> {
    private facts: HeldFacts | undefined;
    private record: HeldRecord | undefined;
    private link: HolderLink | undefined;
    private starting: Promise<void> | undefined;
    private readonly reader: TapeReader;
    private turn: TurnFile;
    // Messages whose loop has begun, and plan cards raised.
    private begun = 0;
    private planned = 0;
    private readonly socket: string;
    // Read and taken by no message's loop yet, and where they go once one listens.
    private pending: Taped[];
    private sink: TapeSink | undefined;
    // The turn answers for its session, so ending the turn is ending what it does.
    private standing = false;
    private letServerGo = (): void => undefined;
    private letGo = false;
    private tapeEnded = false;
    // The server's own stream, as far as the turn needs it beside the tape.
    private readonly stream: BesideTape;
    private readonly raisedCards = new Set<string>();

    constructor(
        protected override readonly deps: HeldSessionDeps,
        takeover?: SessionTakeover,
    ) {
        super(deps, takeover);
        this.socket = heldPaths(deps.run).socket;
        this.record = takeover?.record;
        this.reader = takeover?.reader ?? new TapeReader();
        this.turn = takeover?.turn ?? EMPTY_TURN;
        this.pending = [...(takeover?.past ?? [])];
        this.stream = new BesideTape(this.pending.map(({ event }) => event.id));
    }

    /** What the turn knows of itself; only a turn that said so is held. */
    prepare(facts: HeldFacts): void {
        this.facts = facts;
    }

    protected get known(): boolean {
        return this.record !== undefined;
    }

    protected toldSteers({ steers }: SessionTakeover): ToldSteers {
        return { count: steers.size, again: [] };
    }

    /**
     * The turn's next message to its session: one an earlier daemon sent, or a new one. Undefined where the turn is not held,
     * and ends with the daemon as every one did: its server is not (`tapped`), or no recording started.
     */
    async nextMessage(tapped: Tapped | undefined): Promise<HeldMessage | undefined> {
        if (!(await this.recording(tapped))) {
            return undefined;
        }
        const index = this.begun;
        this.begun += 1;
        return new HeldMessage(
            {
                follow: (messages, endOf) => this.follow(messages, endOf),
                listen: (sink) => {
                    this.sink = sink;
                    return this.pending.splice(0);
                },
                unread: (left) => void this.pending.unshift(...left),
                family: (session) => this.reader.follow(session),
                taken: () => this.reader.taken,
                sent: (message) => this.keep(index, message),
                heardBeside: (event, own) => this.heardBeside(event, own),
                aside: (frame, push, calling) => this.raised(frame, push, calling),
                written: () => this.written(),
                steering: (send) => this.steered(send),
            },
            this.turn.messages[index],
            this.takeover,
        );
    }

    private async keep(index: number, message: SentMessage): Promise<void> {
        const { messages } = this.turn;
        await this.write({ ...this.turn, messages: index < messages.length ? messages.with(index, message) : [...messages, message] });
    }

    private async write(turn: TurnFile): Promise<void> {
        this.turn = turn;
        if (!this.abandoned) {
            await writeTurnFile(this.deps.logs, turn);
        }
    }

    private async recording(tapped: Tapped | undefined): Promise<boolean> {
        const { takeover, facts } = this;
        if (this.abandoned) {
            return false;
        }
        if (this.link !== undefined) {
            return true;
        }
        if (takeover !== undefined) {
            if (tapped === undefined || !sameIdentity(tapped.holder, takeover.record.server)) {
                throw new Error("the server its session was at work on is gone");
            }
            this.holdOn(tapped);
            this.link = takeover.open(this.tape());
            this.books?.log.marked(() => this.mark());
            return true;
        }
        // Asked once: a turn whose first message was not held is not held from its second on.
        if (facts === undefined || tapped === undefined) {
            this.abandoned = true;
            return false;
        }
        this.starting = this.start(facts, tapped);
        await this.starting;
        if (this.link !== undefined) {
            this.holdOn(tapped);
        }
        return this.link !== undefined;
    }

    // Keeps the server up for this turn, between its messages as well (a plan on its card has no session at work).
    private holdOn({ turns }: Tapped): void {
        const { run } = this.deps;
        turns.add(run);
        this.letServerGo = () => void turns.delete(run);
    }

    private async start({ anchor, ...facts }: HeldFacts, tapped: Tapped): Promise<void> {
        const { deps, socket } = this;
        let holder: ProcessIdentity | undefined;
        try {
            await mkdir(heldRoot(), { recursive: true, mode: 0o700 });
            await mkdir(deps.logs, { recursive: true, mode: 0o700 });
            const started = await startTape(tapped, { logs: deps.logs, socket, stamp: workloadStamp(deps.conversationId) });
            holder = started.holder;
            const connected = Promise.withResolvers<boolean>();
            const link = await connectHolder(socket, this.tape(() => connected.resolve(true)));
            const record: HeldRecord = {
                v: 1,
                run: deps.run,
                conversationId: deps.conversationId,
                ...facts,
                carriedCostUsd: this.carriedCostUsd,
                ...started,
                server: { ...tapped.holder, ...opt("relay", tapped.relay) },
                ...opt("anchor", anchor),
                logs: deps.logs,
                settling: false,
                taken: [],
            };
            // On disk before the session is told a word: one at work always has a record, and rows that say it did nothing yet.
            await writeTurnFile(deps.logs, this.turn);
            await writeHeldRecord(record);
            this.record = record;
            this.books?.log.marked(() => this.mark());
            await this.books?.log.settled(SETTLE_MS);
            link.attach(0);
            if (!(await within(connected.promise, CONNECTED_MS, false)) || this.tapeEnded) {
                throw new Error("OpenCode's event stream could not be recorded");
            }
            this.link = link;
        } catch (error) {
            this.letGo = true;
            killIdentity(holder);
            this.record = undefined;
            this.abandoned = true;
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: OpenCode's events could not be recorded, so this turn ends with the daemon as before");
            await this.clear();
        }
    }

    private tape(connected?: () => void): HolderEvents {
        return {
            output: (bytes) => {
                for (const taped of this.reader.take(bytes)) {
                    if (taped.event.type === "server.connected") {
                        connected?.();
                    } else {
                        this.arrived(taped);
                    }
                }
            },
            errors: () => undefined,
            exit: () => this.tapeOver(),
            lost: () => this.tapeOver(),
        };
    }

    private arrived(taped: Taped): void {
        if (this.sink === undefined) {
            this.pending.push(taped);
        } else {
            this.sink(taped);
        }
        this.stream.taped(taped.event.id);
    }

    // A frame from beside the session's events, put on the turn's queue behind what the session had said by then: a card
    // behind the call that asks for it.
    private raised(frame: AgentEvent, push: () => void, calling: () => boolean): void {
        this.aside(frame);
        if (isParkKind(frame.kind) && "requestId" in frame) {
            this.raisedCards.add(frame.requestId);
            this.stream.after(push, calling);
        } else {
            this.stream.after(push);
        }
    }

    // The recording ended before the turn did. With its server gone the turn hears that on the server's own stream; with the
    // server there, the turn goes on from that stream, and nobody can take it over any more.
    private tapeOver(): void {
        if (this.letGo || this.tapeEnded) {
            return;
        }
        this.tapeEnded = true;
        const { deps } = this;
        deps.logger.warn({ conversationId: deps.conversationId, run: deps.run }, "held agents: the recording of this turn's OpenCode events ended early, so it ends with the daemon as before");
        const { taken } = this.reader;
        for (const event of this.stream.end()) {
            this.arrived({ event, end: taken });
        }
        this.abandoned = true;
        this.letServerGo();
        killIdentity(this.record?.holder);
        void this.clear();
    }

    /** One of the session's events as the server's own stream has it: the turn's own copy is the tape's, while there is one. */
    private heardBeside(event: OpenCodeEvent, own: boolean): void {
        if (this.stream.heard(event, own)) {
            this.arrived({ event, end: this.reader.taken });
        }
    }

    private async steered(send: () => Promise<void>): Promise<void> {
        // The row of what was said is drawn in the same breath as it is handed over, but behind it.
        await new Promise(setImmediate);
        await this.written();
        await send();
        this.waiting.shift();
    }

    /** The turn answers for its session from here on: its asks, its forms, its shells. */
    stands(): void {
        this.standing = true;
        this.takeover?.left.stands();
    }

    /** The turn's loop failed: over a session it never got to speak for, that is the takeover not holding, and the turn runs again. */
    failing(): void {
        if (this.takeover !== undefined && !this.standing) {
            this.giveUp();
        }
    }

    /** What was up when the last daemon went and nobody asked again, once the session has asked for what it still waits on. */
    unasked(kinds: readonly ParkedRequest["kind"][]): readonly string[] {
        return (this.takeover?.parked ?? []).flatMap(({ kind, requestId }) => (kinds.includes(kind) && !this.raisedCards.has(requestId) ? [requestId] : []));
    }

    /**
     * The turn's cards, a plan's answer kept with the turn: the loop that asked runs again over what the session said, and
     * its card is answered as the person answered it.
     */
    keepingPlans(cards: ParkedCards): ParkedCards {
        return {
            ...cards,
            create: <K extends AgentReply["kind"]>(kind: K, onAbort: Extract<AgentReply, { kind: K }>, conversationId?: string, options?: Parameters<ParkedCards["create"]>[3]) => {
                const known = kind === "plan" ? this.turn.plans[this.planned++] : undefined;
                if (known !== undefined) {
                    // SAFETY: a plan's answer, for the one kind that reads it back.
                    return { id: known.id, wait: async () => known.settled } as unknown as ReturnType<typeof cards.create<K>>;
                }
                const card = cards.create(kind, onAbort, conversationId, options);
                this.raisedCards.add(card.id);
                if (kind !== "plan") {
                    return card;
                }
                return {
                    id: card.id,
                    wait: async (signal) => {
                        const settled = await card.wait(signal);
                        if (!signal.aborted) {
                            await this.write({ ...this.turn, plans: [...this.turn.plans, { id: card.id, settled } as unknown as PlanAnswer] });
                        }
                        return settled;
                    },
                };
            },
        };
    }

    async settling(): Promise<void> {
        const { deps, record } = this;
        if (record === undefined || this.abandoned) {
            return;
        }
        this.record = { ...record, settling: true };
        // A record that cannot be written costs the next daemon the turn, never this one.
        await writeHeldRecord(this.record).catch((error: Error) =>
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: a held turn's record could not be written"),
        );
    }

    async over(): Promise<void> {
        const { deps, takeover } = this;
        deps.conversations.holdings(HELD_RUNS).drop(deps.run);
        await this.starting;
        // Its turn ended before it could speak for the session (a Stop, a takeover that did not hold), which works on.
        if (takeover !== undefined && (!this.standing || this.failed)) {
            await takeover.left.end();
        }
        this.letGo = true;
        this.letServerGo();
        this.link?.close();
        if (this.record !== undefined && !this.abandoned) {
            this.abandoned = true;
            killIdentity(this.record.holder);
            await this.clear();
        }
    }

    private async clear(): Promise<void> {
        const { deps } = this;
        await removeHeld(deps.run, deps.logs).catch((error: Error) =>
            deps.logger.warn({ err: error, conversationId: deps.conversationId, run: deps.run }, "held agents: what a finished turn's recording kept could not be removed, the next start does it"),
        );
    }
}
