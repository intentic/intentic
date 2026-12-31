import type { OpenCodeEvent } from "@opencode/client";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { opt } from "../../../opt.js";
import type { MessageEnd } from "../../../agent/run/held/held-position.js";
import type { TurnTokens } from "../../decorators/vendor-events.js";
import type { HandedOver } from "../opencode-turn.js";
import type { Taped } from "./session-tape.js";
import type { SentMessage } from "./turn-file.js";

// One message of a held turn (held-session.ts) and the stretch of the tape its loop reads. A new one is written down before
// its session hears it. One an earlier daemon sent is read again: whole, where that daemon's loop was done with it, or up
// to what has been said by now and then on, live.

export type TapeSink = (taped: Taped) => void;

/** The turn it is of, as far as one message reaches into it. */
interface MessageTurn {
    readonly follow: <M>(messages: AsyncIterator<M>, endOf: (message: M) => MessageEnd) => AsyncIterator<M>;
    // Hears the tape from here on; answers what was read of it before.
    readonly listen: (sink: TapeSink) => Taped[];
    // Hands back what belongs to a later message.
    readonly unread: (left: readonly Taped[]) => void;
    readonly family: (session: string) => void;
    readonly taken: () => number;
    readonly sent: (message: SentMessage) => Promise<void>;
    // `own`: of one of the turn's sessions.
    readonly heardBeside: (event: OpenCodeEvent, own: boolean) => void;
    // `calling`: whether a call of its sessions runs by now.
    readonly aside: (event: AgentEvent, push: () => void, calling: () => boolean) => void;
    readonly written: () => Promise<void>;
    readonly steering: (send: () => Promise<void>) => Promise<void>;
}

/** What an earlier daemon left of the turn, as a message of it reads that. */
interface MessagePast {
    readonly last: number;
    readonly steers: ReadonlySet<string>;
}

export interface MessageSession {
    readonly sessionId: string;
    readonly created: boolean;
    readonly spent: TurnTokens | undefined;
}

// Ids as OpenCode makes its own: a prefix, twelve hex digits of the time (with a count within the millisecond), and
// fourteen characters of anything.
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
let counted = 0;
const messageId = (): string => {
    counted = (counted + 1) % 0x1000;
    const time = (BigInt(Date.now()) * 0x1000n + BigInt(counted)).toString(16).padStart(12, "0").slice(-12);
    const rest = [...crypto.getRandomValues(new Uint8Array(14))].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
    return `msg_${time}${rest}`;
};

// Where the rows stand is counted in half bytes: an event is done with at twice the byte it ends at, and what the loop draws
// once its session is done (a usage, a plan's card) belongs to the half after the last it read, so a turn cut between the
// two is told from one cut after both.
const doneAt = (end: number): number => end * 2;
const overAt = (end: number): number => end * 2 + 1;

/** The most a position can say of `bytes` of tape. */
export const furthest = overAt;

/** In the queue where the past ends: everything after it is live. */
export interface CaughtUp {
    readonly type: "intentic.caught-up";
}

export class HeldMessage {
    private kept: SentMessage | undefined;
    // The last event the loop read.
    private read: number;
    private isBehind: boolean;
    // The calls of its sessions that run.
    private readonly calls = new Set<string>();
    private readonly ends = new WeakMap<object, number>();
    private source: () => Promise<unknown> = () => Promise.resolve(undefined);
    private readonly items: AsyncIterator<unknown>;

    constructor(
        private readonly turn: MessageTurn,
        /** What an earlier daemon sent, which this one says again to nobody. */
        readonly sent: SentMessage | undefined,
        private readonly past: MessagePast | undefined,
    ) {
        this.kept = sent;
        this.read = sent?.from ?? 0;
        this.isBehind = sent !== undefined;
        this.items = turn.follow(
            { next: async () => ({ done: false, value: await this.source() }) },
            (item) => {
                const end = this.endOf(item);
                return { at: end === undefined ? undefined : doneAt(end) };
            },
        );
    }

    private endOf(item: unknown): number | undefined {
        return typeof item === "object" && item !== null ? this.ends.get(item) : undefined;
    }

    /** An earlier daemon's loop was done with it. */
    get over(): boolean {
        return this.sent?.until !== undefined;
    }

    /** What the loop reads now was said before this daemon came. */
    get behind(): boolean {
        return this.isBehind;
    }

    /** A call of its sessions runs, and may be one that waits at the daemon's door to ask again (agent/run/held/relay). */
    get calling(): boolean {
        return this.calls.size > 0;
    }

    caughtUp(): void {
        this.isBehind = false;
    }

    /**
     * Has the session's events, and its children's, go to `deliver` from here on; it answers what it queued for one. What was
     * said before this daemon came is all delivered before anything is waited for, so the card of a call that waited at the
     * daemon's door comes behind it.
     */
    async begin(session: MessageSession, deliver: (event: OpenCodeEvent | CaughtUp) => object | undefined): Promise<void> {
        const { turn, sent } = this;
        const hear: TapeSink = ({ event, end }) => {
            if (event.type === "session.tool.called") {
                this.calls.add(event.data.id);
            } else if (event.type === "session.tool.success" || event.type === "session.tool.failed") {
                this.calls.delete(event.data.id);
            }
            const item = deliver(event);
            if (item !== undefined) {
                this.ends.set(item, end);
            }
        };
        if (sent !== undefined) {
            for (const taped of turn.listen(hear)) {
                if (taped.end > sent.from) {
                    hear(taped);
                }
            }
            deliver({ type: "intentic.caught-up" });
            return;
        }
        const from = turn.taken();
        this.read = from;
        turn.family(session.sessionId);
        turn.listen(hear);
        await this.keep({ from, sessionId: session.sessionId, created: session.created, ...opt("spent", session.spent), sent: [] });
    }

    /** Everything of a message an earlier daemon's loop was done with, in order. */
    async *again(): AsyncGenerator<OpenCodeEvent> {
        const { from = 0, until = 0 } = this.sent ?? {};
        const left = this.turn.listen(() => undefined);
        const mine = left.filter(({ end }) => end > from && end <= until);
        this.turn.unread(left.filter(({ end }) => end > until));
        for (const { event, end } of mine) {
            this.ends.set(event, end);
            await this.next(async () => event);
            yield event;
        }
        this.read = until;
        await this.passed();
    }

    /** The loop's next item, from `source`, once it is done with the one before. */
    async next<T>(source: () => Promise<T>): Promise<T> {
        this.source = source;
        // SAFETY: the iterator answers what the source it was just given does.
        const item = (await this.items.next()).value as T;
        this.read = this.endOf(item) ?? this.read;
        return item;
    }

    /** An id for words about to go out, kept before they do; `command` for one that goes as a slash command. */
    async sending(command: boolean): Promise<string> {
        const id = messageId();
        const { kept } = this;
        if (kept !== undefined) {
            await this.keep({ ...kept, sent: [...kept.sent, id], ...opt("command", command || undefined) });
        }
        return id;
    }

    /** The loop is done with the session, `handed` where it ends the turn itself; kept before anything is done about it. */
    async closing(handed?: HandedOver["frame"]): Promise<void> {
        const { kept } = this;
        if (kept !== undefined) {
            await this.keep({ ...kept, until: this.read, ...opt("handed", handed) });
        }
    }

    /** What follows is drawn once the session is done. */
    async passed(): Promise<void> {
        const over = {};
        await this.turn.follow({ next: async () => ({ done: false, value: over }) }, () => ({ at: overAt(this.read) })).next();
    }

    /** Said before this daemon came, with more of the session after it: whatever it called for has been done. */
    superseded(event: OpenCodeEvent): boolean {
        return this.isBehind && (this.ends.get(event) ?? 0) < (this.past?.last ?? 0);
    }

    /** One of the messages said into the turn, taken in by the session while an earlier daemon was there. */
    steer(inboxID: string): boolean {
        return this.isBehind && this.past?.steers.has(inboxID) === true;
    }

    heardBeside(event: OpenCodeEvent, own: boolean): void {
        this.turn.heardBeside(event, own);
    }

    /** Puts a frame from beside the session's events on the turn's queue, behind those it came after. */
    aside(frame: AgentEvent, push: () => void): void {
        this.turn.aside(frame, push, () => this.calling);
    }

    /** Everything drawn so far is on disk: waited for before the session is told anything a card or a row of it says. */
    settled(): Promise<void> {
        return this.turn.written();
    }

    /** Sends one message said into the turn, once the row of it is on disk. */
    steering(send: () => Promise<void>): Promise<void> {
        return this.turn.steering(send);
    }

    private async keep(message: SentMessage): Promise<void> {
        this.kept = message;
        await this.turn.sent(message);
    }
}
