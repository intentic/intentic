// WHEN A TURN STANDS WHERE ITS AGENT DOES AGAIN, after a daemon went (held-run.ts `pastPlayed`). An agent says that it is about to
// make a call and then asks about it, over another way than its output: answered before its past was played, the question's card
// would be drawn above the call it is about, and above whatever else was said meanwhile.

// The loop has nothing left to go on with. Not every line the agent said becomes a message of the loop's, so the last of them
// may never be reached, and one that sits on a card asks for no more until a person answered.
const QUIET_MS = 250;

export class PastPlayed {
    readonly done: Promise<void>;
    private settle: () => void = () => undefined;
    private over = false;
    // All of the past was handed to the loop's client.
    private handed = false;
    private moves = 0;
    private quiet: ReturnType<typeof setTimeout> | undefined;

    /** `said`: how much output the agent had made when this daemon came. */
    constructor(private readonly said: number) {
        this.done = new Promise((resolve) => (this.settle = resolve));
    }

    /** Nothing of the past is still on its way to the client. */
    allHanded(): void {
        if (!this.handed) {
            this.handed = true;
            this.moved();
        }
    }

    /** The client was given a line, or the loop asked for its next message. */
    moved(): void {
        this.moves += 1;
        if (!this.handed || this.over) {
            return;
        }
        clearTimeout(this.quiet);
        this.quiet = setTimeout(() => {
            // A daemon that starts blocks its loop for longer than this: what was due meanwhile comes first.
            const { moves } = this;
            setImmediate(() => {
                if (moves === this.moves) {
                    this.finish();
                }
            });
        }, QUIET_MS);
    }

    /** The loop is done with everything up to `at`. */
    reached(at: number): void {
        if (at >= this.said) {
            this.finish();
        }
    }

    private finish(): void {
        this.over = true;
        clearTimeout(this.quiet);
        this.settle();
    }
}
