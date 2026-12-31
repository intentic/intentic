import type { OpenCodeEvent } from "@opencode/client";
import { isTaped } from "./session-tape.js";

// THE SERVER'S OWN STREAM, BESIDE A TURN'S TAPE OF IT. The turn reads its events from the tape (session-tape.ts), which comes
// a moment behind the stream. So the stream is kept as a second copy, for a tape that ends before the turn does, and to
// know what a card came after: it is raised by the server itself or by a call of the session's, and is often here before
// the tape has the call it is about.

// The newest events heard here, to go on from should the tape end while its server runs.
const RECENT = 1_024;
// The newest events the tape has had, to know one heard here by.
const SEEN = 4 * RECENT;
// How long a card waits for the event it came after.
const LATE_MOST_MS = 2_000;

interface Late {
    ready: () => boolean;
    readonly push: () => void;
}

export class BesideTape {
    private readonly seen: Set<string>;
    private recent: OpenCodeEvent[] = [];
    // The newest of them that is of the turn's own sessions.
    private newest: string | undefined;
    private readonly late: Late[] = [];
    private ended = false;

    /** `past`: what the tape holds already. */
    constructor(past: readonly string[] = []) {
        this.seen = new Set(past.slice(-SEEN));
    }

    /** The turn has this event of the tape's. */
    taped(id: string): void {
        this.seen.add(id);
        if (this.seen.size > SEEN) {
            const [oldest = id] = this.seen;
            this.seen.delete(oldest);
        }
        this.letIn();
    }

    /** An event of the stream's, `own` where it is one of the turn's sessions'. True where the turn has it from here: its tape is over. */
    heard(event: OpenCodeEvent, own: boolean): boolean {
        if (this.ended) {
            return !this.seen.has(event.id);
        }
        if (isTaped(event.type)) {
            this.recent.push(event);
            this.newest = own ? event.id : this.newest;
        }
        if (this.recent.length > RECENT) {
            this.recent = this.recent.slice(-RECENT / 2);
        }
        return false;
    }

    /** The tape is over: what was heard here and is not on it, in order. */
    end(): readonly OpenCodeEvent[] {
        this.ended = true;
        return this.recent.splice(0).filter(({ id }) => !this.seen.has(id));
    }

    /**
     * Has `push` put a frame on the turn's queue once the tape has what the turn's sessions had said by now, and `shown`
     * says what the frame is about is there: a call can be at the daemon's door before the stream has it either.
     */
    after(push: () => void, shown: () => boolean = () => true): void {
        const { newest } = this;
        const late: Late = { ready: () => (newest === undefined || this.seen.has(newest)) && shown(), push };
        this.late.push(late);
        this.letIn();
        if (this.late.includes(late)) {
            setTimeout(() => {
                late.ready = () => true;
                this.letIn();
            }, LATE_MOST_MS).unref();
        }
    }

    private letIn(): void {
        for (let [next] = this.late; next?.ready() === true; [next] = this.late) {
            this.late.shift();
            next.push();
        }
    }
}
