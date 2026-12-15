/* FRAMES A RUNNER KEEPS FOR WHOEVER READS THEM, IN ORDER, AS OFTEN AS IT TAKES: what it holds of a turn (remote-turns.ts)
   and of an offloaded line (offload/held-commands.ts), each made whether or not a parent listens. Frame N is the Nth
   ever appended, counting from zero, so a parent that saw N of them reads on from the next one on any socket. Past the
   budget the oldest are let go; a reader starting before them gets the frame `dropped` makes for the gap first, which
   stands for all `count` of them: a reader counting what it has, to read on from after a drop, counts it as `count`,
   so the frame has to carry it (`skipped` in remote-turns.ts and held-commands.ts). Counted as one, the next read starts too early and
   replays frames the reader already has. */

const sizeOf = <T>(frame: T): number => {
    try {
        return JSON.stringify(frame).length;
    } catch {
        // allow(silent-catch): an unserializable frame could not cross the socket either; it costs nothing here.
        return 0;
    }
};

// What reading one position gave: the frame, and the position to read next.
interface FrameRead<T> {
    readonly frame: T;
    readonly next: number;
}

export class HeldFrames<T> {
    private readonly frames: T[] = [];
    private readonly sizes: number[] = [];
    // The first kept frame's number.
    private base = 0;
    private bytes = 0;
    private closed = false;
    private wakers: (() => void)[] = [];

    constructor(
        private readonly budgetBytes: number,
        // The frame standing for `count` frames let go before the first kept one, saying how many for a reader to count.
        private readonly dropped: (count: number) => T,
    ) {}

    get count(): number {
        return this.base + this.frames.length;
    }

    get open(): boolean {
        return !this.closed;
    }

    append(frame: T): void {
        const size = sizeOf(frame);
        this.frames.push(frame);
        this.sizes.push(size);
        this.bytes += size;
        // Always keeps the newest frame, whatever its size.
        while (this.bytes > this.budgetBytes && this.frames.length > 1) {
            this.frames.shift();
            this.bytes -= this.sizes.shift() ?? 0;
            this.base += 1;
        }
        this.wake();
    }

    // No frame comes after this one: every reader ends once it has read the last.
    close(): void {
        this.closed = true;
        this.wake();
    }

    // Frame number `index`, or the one standing for those let go before it; `next` is where to read on.
    private at(index: number): FrameRead<T> {
        const frame = index < this.base ? undefined : this.frames[index - this.base];
        return frame === undefined ? { frame: this.dropped(this.base - index), next: this.base } : { frame, next: index + 1 };
    }

    // The frames after the first `after`, then each as it comes until `close`; a reader whose `signal` aborts ends at once.
    async *follow(after: number, signal?: AbortSignal): AsyncGenerator<T> {
        let next = after;
        for (;;) {
            while (next < this.count) {
                const { frame, next: following } = this.at(next);
                next = following;
                yield frame;
            }
            if (this.closed || signal?.aborted === true) {
                return;
            }
            await new Promise<void>((resolve) => {
                const done = (): void => {
                    signal?.removeEventListener("abort", done);
                    resolve();
                };
                this.wakers.push(done);
                signal?.addEventListener("abort", done, { once: true });
            });
        }
    }

    private wake(): void {
        const waiting = this.wakers;
        this.wakers = [];
        for (const resolve of waiting) {
            resolve();
        }
    }
}
