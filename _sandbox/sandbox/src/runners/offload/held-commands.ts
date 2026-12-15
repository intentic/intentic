import type { RunnerCommandFrame } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { HeldFrames } from "../held-turns/held-frames.js";
import { type OutputPlan, planFrames } from "./runner-outputs.js";

/* AN OFFLOADED LINE OUTLIVES THE SOCKET IT WAS SENT OVER (2026-12-15). A run used to be its stream: when the parent's
   link dropped, oRPC ended the stream, and the stream's end gave the run's tree back to the pool and deleted its scratch
   folder while the line went on running in that tree, out of the cancel table and past its timeout, with an exit nobody
   could read; the parent failed the run on the spot. On shinobi-society's omen-runner, whose link dropped 55 times in 8
   days (most back within 2 to 40 seconds), agents took to running their crates at home instead (2026-12-13).

   Here the run belongs to the runner, as a turn does (held-turns/remote-turns.ts). Its frames are numbered and kept in
   order (held-turns/held-frames.ts); its outputs, planned before the first goes back (runner-outputs.ts), are read from
   its tree again from any piece; its exit comes last. A parent reads it from any frame on any socket
   (runnerContract.attachCommand) and says when it has the exit (ackCommand), which is when the tree goes back. A run
   nobody follows for COMMAND_UNFOLLOWED_MS is stopped and its tree given back: its parent stopped waiting long before.
   A run sent without `reattach`, by a parent that cannot pick it back up, is let go as its exit is sent, and stopped
   the moment its one stream dies, since nobody will read it again; so is one its parent stopped (cancel), which no
   parent picks back up either: its caller went away, so the ack its exit waited for never comes, and its tree used to
   sit out COMMAND_UNFOLLOWED_MS with every other line waiting for it. */

// Past this, a run's oldest frames are let go; far above a build's output, it only bounds a runaway one.
const COMMAND_FRAMES_BUDGET_BYTES = 32 * 1024 * 1024;

// How long a run nobody follows waits for its parent: past the parent's own wait for a runner that dropped
// (command-relay.ts RUNNER_COMMAND_GONE_MS), measured from when this side saw its stream go, which is never before.
export const COMMAND_UNFOLLOWED_MS = 15 * 60_000;

type ExitFrame = Extract<RunnerCommandFrame, { kind: "exit" }>;

// How the line ended: the outputs that go back, and the exit that follows them.
export interface CommandEnding {
    readonly plan: OutputPlan;
    readonly exit: ExitFrame;
}

// Read afresh at each use: a socket can go between two of them.
const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

// Stands for the `count` frames let go (`skipped`), which the parent adds to its count (command-relay.ts): counted as one,
// its next re-attach read on from too early and replayed output, and file pieces, it already had.
const droppedStatus = (count: number): RunnerCommandFrame => ({
    kind: "status",
    text: `${String(count)} earlier pieces of this run's output were too many to keep on the runner, so what follows starts after them`,
    skipped: count,
});

export class HeldCommand {
    // Stops the line: a cancel, its timeout, or nobody following it any more.
    readonly controller = new AbortController();
    private readonly frames: HeldFrames<RunnerCommandFrame>;
    private ending: CommandEnding | undefined;
    private followers = 0;
    // The parent has the exit, or (without `reattach`) its one stream was read past it.
    private collected = false;
    private abandoned = false;
    private unfollowed: NodeJS.Timeout | undefined;
    private released: Promise<void> | undefined;

    constructor(
        // RunnerCommandStart `reattach`: the parent picks the run back up after a drop and acks its end. Cleared by a
        // cancel: a stopped run is picked back up by nobody.
        private reattach: boolean,
        // Gives back the run's tree and scratch; called once, after the line is done and nobody needs what it left.
        private readonly release: () => Promise<void>,
        private readonly unfollowedMs: number = COMMAND_UNFOLLOWED_MS,
        framesBudgetBytes: number = COMMAND_FRAMES_BUDGET_BYTES,
    ) {
        this.frames = new HeldFrames(framesBudgetBytes, droppedStatus);
        // Counted from now, not from a first follower leaving: a stream oRPC never iterates (its socket went, or its
        // request was already aborted, before the first frame was asked for) never joins, and would hold the run until
        // the runner restarts.
        this.awaitFollower();
    }

    // One of the line's frames as it comes (a status, its output).
    readonly push = (frame: RunnerCommandFrame): void => this.frames.append(frame);

    // The line is done and what it left is read: followers go on to its outputs, then its exit.
    end(ending: CommandEnding): void {
        this.ending = ending;
        this.frames.close();
        void this.settle();
    }

    // The parent has the exit: the run is collected. Before the line is done, the parent cannot have it.
    ack(): void {
        if (this.ending !== undefined) {
            this.collected = true;
            void this.settle();
        }
    }

    // The parent stopped the run: the line stops, and the run is one nobody picks back up. Let go as it ends once nobody
    // follows it, or by a follower still reading as it reads the exit.
    cancel(reason: Error): void {
        this.reattach = false;
        this.controller.abort(reason);
        if (this.followers === 0) {
            this.abandon();
        }
    }

    // The run's frames after the first `after`, live until its exit. `signal` is the stream's own, aborted when its socket
    // goes: the run carries on whoever follows it.
    async *follow(after: number, signal?: AbortSignal): AsyncGenerator<RunnerCommandFrame> {
        const leave = this.join(signal);
        let delivered = false;
        try {
            yield* this.frames.follow(after, signal);
            const ending = this.ending;
            if (ending === undefined || aborted(signal)) {
                return;
            }
            const from = Math.max(0, after - this.frames.count);
            if (from > ending.plan.frames) {
                return;
            }
            yield* planFrames(ending.plan, from, signal === undefined ? this.controller.signal : AbortSignal.any([signal, this.controller.signal]));
            if (aborted(signal)) {
                return;
            }
            yield ending.exit;
            // Reached only once the reader asks past the exit: it took it.
            delivered = true;
        } finally {
            await leave(delivered);
        }
    }

    // Counts a follower in until its stream ends or its socket goes, whichever is first.
    private join(signal: AbortSignal | undefined): (delivered: boolean) => Promise<void> {
        this.followers += 1;
        clearTimeout(this.unfollowed);
        let left = false;
        const leave = async (delivered: boolean): Promise<void> => {
            if (left) {
                return;
            }
            left = true;
            signal?.removeEventListener("abort", gone);
            this.followers -= 1;
            if (delivered && !this.reattach) {
                this.collected = true;
            }
            if (this.followers === 0 && !this.collected) {
                this.unwatched();
            }
            await this.settle();
        };
        const gone = (): void => void leave(false);
        signal?.addEventListener("abort", gone, { once: true });
        return leave;
    }

    // Nobody follows the run now: one sent without `reattach` never will again; one with it waits for its parent.
    private unwatched(): void {
        if (!this.reattach) {
            this.abandon();
            return;
        }
        this.awaitFollower();
    }

    private awaitFollower(): void {
        clearTimeout(this.unfollowed);
        this.unfollowed = setTimeout(() => this.abandon(), this.unfollowedMs);
        this.unfollowed.unref();
    }

    private abandon(): void {
        clearTimeout(this.unfollowed);
        this.abandoned = true;
        this.controller.abort(new Error("nobody follows it any more"));
        void this.settle();
    }

    private async settle(): Promise<void> {
        if (this.ending === undefined || (!this.collected && !this.abandoned)) {
            return;
        }
        clearTimeout(this.unfollowed);
        this.released ??= this.release();
        await this.released;
    }
}
