import { within } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnTaint } from "../../../guard/turn-taint.js";
import { opt } from "../../../opt.js";
import type { RunMark } from "../../../sessions/run-log.js";
import type { SteeringQueue } from "../../checkpoints/agent-steering.js";
import { type Held, type HeldBooks, type HeldDeps, HELD_RUNS, type Takeover, TakeoverFailed } from "./held.js";

// HOW FAR A TURN'S ROWS GO INTO WHAT ITS AGENT SAID, which the run's log keeps (sessions/run-log.ts) for the daemon after
// this one: it plays the agent's output from the start, draws nothing of what the rows hold, and goes on from there.
//
// The pipeline of a turn is pulled: a frame is asked for once the one before it was folded, drawn and sent. So the
// position moves in the turn's own order of events. `follow` marks where each of the agent's messages ends, `paced` reads
// the marks back as the turn gets to them, and what the run log writes down is the last one reached. A loop that puts its
// frames through a queue has the marks go through it too; one that is a generator over the messages needs none
// (`pulled`): asked for the next message, it has drawn the last.

// The end of one message of the agent's, in the queue its frames go through.
export class Reached {
    constructor(readonly at: number) {}
}

/** Where one message of the agent's ends in its output; undefined for one that did not come from there. */
export interface MessageEnd {
    readonly at: number | undefined;
    // The loop may sit on this one before it says what became of it, so it is done with only once the message after it is.
    readonly satOn?: boolean;
}

/** What was said into the turn and the agent was told, by the time this daemon came. */
export interface ToldSteers {
    readonly count: number;
    // Said to the loop again, whose own doing they were part of (held-engine.ts HeldPast).
    readonly again: readonly string[];
}

// How long an answer to the agent waits for what it answers to be on disk: a disk that takes longer costs the next daemon
// at most a row.
export const SETTLE_MS = 500;

export abstract class HeldPosition<T extends Takeover = Takeover> implements Held {
    protected books: HeldBooks | undefined;
    protected carriedCostUsd = 0;
    // What was said into the turn and not to the agent yet.
    protected waiting: string[] = [];
    // Nobody takes this run over any more, though its agent may work on.
    protected abandoned = false;
    protected failed = false;
    // The loop waits for the agent's next message.
    protected reading = false;
    private posture: { mode: PermissionMode } | undefined;
    private taint: Pick<TurnTaint, "source"> | undefined;
    private steering: SteeringQueue | undefined;
    // Everything the agent said up to here is in the rows.
    private at: number;
    // Part of the message after it is too, or a frame is being drawn right now: the rows are ahead of `at`.
    private partial = false;
    private drawing = false;
    // The turn is over but for its settlement, which another daemon does over.
    private closed = false;
    // The mode the rows stand in is the posture's again (`mark`'s until then).
    private caughtUp = false;
    private message: MessageEnd | undefined;
    private readonly fromAgent = new WeakMap<AgentEvent, "played" | "new">();
    // Frames that did not come out of the agent's stream (a card, a page) and are not drawn yet; `unwritten`, or not on disk.
    private readonly beside = new WeakSet<AgentEvent>();
    private asides = 0;
    private drained: (() => void)[] = [];
    private unwritten = false;
    private playing = false;

    constructor(
        protected readonly deps: HeldDeps,
        readonly takeover?: T,
    ) {
        this.at = takeover?.mark.at ?? 0;
        this.waiting = [...(takeover?.mark.said.waiting ?? [])];
        deps.conversations.holdings(HELD_RUNS).hold(deps.conversationId, deps.run, this);
    }

    /** There is an agent, and a record of it, for a mark to be about. */
    protected abstract get known(): boolean;

    /** What the taken-over agent had been told of what was said into its turn. */
    protected abstract toldSteers(takeover: T): ToldSteers;

    /** Everything up to `at` is drawn. */
    protected handled(_at: number): void {}

    /** The loop asked for the next message. */
    protected awaited(): void {}

    /** The taken-over agent's client stands where it stood: from here on a failure is the turn's own. */
    protected get opened(): boolean {
        return true;
    }

    abstract settling(): Promise<void>;
    abstract over(): Promise<void>;

    get replaying(): boolean {
        return this.playing;
    }

    get writtenElsewhere(): boolean {
        return this.failed || this.takeover?.record.settling === true;
    }

    giveUp(): void {
        this.failed = true;
    }

    get givenUp(): boolean {
        return this.failed;
    }

    keptBy(books: HeldBooks): void {
        this.books = books;
    }

    /** What of the running turn neither its rows nor its agent's output says. */
    watch(turn: { readonly posture: { mode: PermissionMode }; readonly carriedCostUsd: number }): void {
        this.posture = turn.posture;
        this.carriedCostUsd = turn.carriedCostUsd;
    }

    tainting(taint: Pick<TurnTaint, "source">): void {
        this.taint = taint;
    }

    hearSteers(steering: SteeringQueue): void {
        const { takeover } = this;
        this.steering = steering;
        const listen = (): void => {
            steering.heard = (text) => this.waiting.push(text);
        };
        if (takeover === undefined) {
            listen();
            return;
        }
        // What the agent was told is in its input log, which is ahead of the mark; what it was not is said now.
        const { count, again } = this.toldSteers(takeover);
        const missing = Math.max(0, takeover.mark.said.count - count);
        const owed = missing === 0 ? [] : this.waiting.slice(-missing);
        this.waiting = [];
        for (const text of again) {
            steering.push(text);
        }
        steering.delivered = count;
        listen();
        for (const text of owed) {
            steering.push(text);
        }
    }

    /** A frame on its way into the turn from beside the agent's stream. */
    aside(event: AgentEvent): void {
        this.beside.add(event);
        this.asides += 1;
        this.unwritten = true;
    }

    drawnBeside(): void {
        this.unwritten = true;
    }

    /** `messages`, each ending where `endOf` says, with `reached` told as the loop is done with one. */
    follow<M>(messages: AsyncIterator<M>, endOf: (message: M) => MessageEnd, reached: (mark: Reached) => void = ({ at }) => this.reached(at)): AsyncIterator<M> {
        return {
            // The loop asks for the next message once every frame of the last one was taken.
            next: async () => {
                this.messageOver(reached);
                this.reading = true;
                this.awaited();
                const step = await messages.next().finally(() => (this.reading = false));
                if (step.done !== true) {
                    const end = endOf(step.value);
                    this.message = { ...end, at: end.at ?? this.message?.at ?? 0 };
                }
                return step;
            },
            return: async (value) => (await messages.return?.(value)) ?? { done: true, value: undefined },
        };
    }

    private messageOver(reached: (mark: Reached) => void): void {
        const past = this.message;
        if (past?.at !== undefined && past.satOn !== true) {
            reached(new Reached(past.at));
        }
        const { takeover, posture } = this;
        if (!this.caughtUp && (takeover === undefined || (past?.at ?? 0) >= takeover.mark.at)) {
            this.caughtUp = true;
            // An approval moves the mode without the agent saying so, so what was played may have left it where it was before.
            const mode = takeover?.mark.mode;
            if (mode !== undefined && posture !== undefined) {
                posture.mode = mode as PermissionMode;
            }
        }
    }

    /** A frame out of the agent's stream, before it goes into the turn's queue. */
    streamed(event: AgentEvent): void {
        // One from before the agent's first word is in the rows once they hold any of its.
        const from = this.takeover?.mark.at ?? 0;
        this.fromAgent.set(event, from > 0 && (this.message?.at ?? 0) <= from ? "played" : "new");
    }

    /**
     * The frames of a loop that is a generator over the messages: what is not from beside is out of the one it is on. A
     * loop that fails before it has said the prompt again did so over the takeover, and its turn runs again; one that was
     * stopped (`signal`) did not fail.
     */
    pulled(frames: AsyncIterable<AgentEvent>, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
        return this.paced(this.attributed(frames, () => !this.opened && signal?.aborted !== true));
    }

    private async *attributed(frames: AsyncIterable<AgentEvent>, unopened: () => boolean): AsyncGenerator<AgentEvent> {
        for await (const event of frames) {
            if (event.kind === "error" && unopened()) {
                this.giveUp();
                return;
            }
            if (!this.beside.has(event)) {
                this.streamed(event);
            }
            yield event;
        }
        if (unopened()) {
            this.giveUp();
        }
    }

    /** The turn's queue, keeping the position as the turn gets through it. */
    async *paced(queue: AsyncIterable<AgentEvent | Reached>): AsyncGenerator<AgentEvent> {
        for await (const item of queue) {
            if (item instanceof Reached) {
                this.reached(item.at);
                continue;
            }
            const from = this.fromAgent.get(item);
            if (from !== "played" && this.failed) {
                break;
            }
            this.playing = from === "played";
            this.drawing = true;
            this.partial ||= from === "new";
            this.closed ||= item.kind === "error" && endsTurn(item.code);
            yield item;
            this.playing = false;
            this.drawing = false;
            if (from === undefined) {
                this.asideDrawn();
            }
        }
        this.closed = true;
        if (this.failed) {
            throw new TakeoverFailed(this.opened ? "its agent was gone before this daemon had all it had said" : "its client could not be opened on it");
        }
    }

    private reached(at: number): void {
        this.partial = false;
        const moved = at > this.at;
        this.at = Math.max(this.at, at);
        this.handled(at);
        if (moved && this.marking) {
            this.books?.log.moved();
        }
    }

    private asideDrawn(): void {
        this.asides -= 1;
        if (this.asides === 0) {
            for (const resolve of this.drained.splice(0)) {
                resolve();
            }
        }
        if (this.marking && !this.partial) {
            this.books?.log.moved();
        }
    }

    private get marking(): boolean {
        return this.known && !this.closed && !this.abandoned;
    }

    /** Where the run stands, or undefined while the rows are ahead of anything that names. */
    protected mark(): RunMark | undefined {
        const { books, takeover } = this;
        if (books === undefined || !this.marking || this.drawing || this.partial) {
            return undefined;
        }
        return {
            at: this.at,
            rows: books.rows(),
            standing: books.standing(),
            ...opt("mode", this.caughtUp ? this.posture?.mode : takeover?.mark.mode),
            ...opt("tainted", this.taint?.source() ?? takeover?.mark.tainted),
            said: { count: this.steering?.delivered ?? takeover?.mark.said.count ?? 0, waiting: [...this.waiting] },
        };
    }

    /** The agent is about to be answered on the message the loop is on: it is as far as the rows go, with all it drew. */
    protected drawnThrough(): void {
        const { message } = this;
        if (message?.at !== undefined) {
            this.unwritten = true;
            this.reached(message.at);
        }
    }

    /** What the agent is about to be answered on is drawn and on disk first, so no daemon after this one asks or shows it again. */
    async written(): Promise<void> {
        if (!this.unwritten) {
            return;
        }
        this.unwritten = false;
        if (this.asides > 0) {
            await within(new Promise<void>((resolve) => this.drained.push(resolve)), SETTLE_MS, undefined);
        }
        if (this.marking) {
            await this.books?.log.settled(SETTLE_MS);
        }
    }
}
