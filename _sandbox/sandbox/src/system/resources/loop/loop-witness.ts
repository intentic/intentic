import { type MessagePort, MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { siblingModule } from "@intentic/base/worker-calls";
import type { Logger } from "pino";

/* WHAT THE MAIN THREAD WAS DOING WHILE ITS LOOP STOOD STILL (2026-12-31). The watchdog (loop-watchdog.ts) looks at a stall
   once it is over, so it could say how long it was and never where: finding the line took a guess and a rebuild with more
   logging. A thread beside the loop looks while it is stuck: at the JavaScript, which its inspector interrupts to read the
   stack and lets go on, and at the call a thread is waiting in when it is in the kernel, which nothing can interrupt. There
   the stack is read at the first function entered after the call returns: most often inside whoever made it, or just past it.

   While the loop is healthy it costs one look of its own at a shared number each second and a half, and none while the daemon
   is idle. The debugger is on only from a stall's first look to its end. */

/** One look at the main thread while its loop was late. */
export interface LoopSighting {
    // When, and how late the loop was by then.
    readonly at: number;
    readonly lateMs: number;
    // The JavaScript it was in, innermost first, as `function file:line`.
    readonly stack?: readonly string[];
    // What the kernel says of the thread: running or asleep, in which call and on which file.
    readonly thread?: string;
    // The kernel's own stack, where this process may read it.
    readonly kernel?: string;
}

export interface WitnessThread {
    // When the loop last ticked (hrtime, ns), and how long it then said it would be until the next tick (ns); 0 while idle.
    readonly beat: SharedArrayBuffer;
    readonly port: MessagePort;
    // The daemon's log file, which hears of a stall too long to count on the loop ever saying it.
    readonly log: string | undefined;
}

export interface LoopWitness {
    // The loop ticked, and will again in `nextMs`; undefined while nobody waits on it, when it is not watched.
    readonly ticked: (nextMs: number | undefined) => void;
    // What was seen since `at`, oldest first; each is told once.
    readonly seen: (at: number) => readonly LoopSighting[];
    readonly stop: () => void;
}

export const startLoopWitness = (logger: Pick<Logger, "warn">, log?: string): LoopWitness => {
    const beat = new SharedArrayBuffer(2 * BigInt64Array.BYTES_PER_ELEMENT);
    const [last, next] = [0, 1];
    const shared = new BigInt64Array(beat);
    const { port1: heard, port2: port } = new MessageChannel();
    let watching = false;
    let worker: Worker | undefined = new Worker(siblingModule(import.meta, "loop-witness-worker"), {
        workerData: { beat, port, log } satisfies WitnessThread,
        transferList: [port],
    });
    worker.unref();
    heard.unref();
    worker.on("error", (error) => {
        worker = undefined;
        logger.warn({ err: error }, "loop witness: its thread ended, so a stall is reported without what the daemon was in the middle of");
    });
    return {
        ticked: (nextMs) => {
            Atomics.store(shared, last, process.hrtime.bigint());
            Atomics.store(shared, next, BigInt(nextMs ?? 0) * 1_000_000n);
            // A thread that found nothing to watch sleeps until it is told there is.
            if (nextMs !== undefined && !watching) {
                heard.postMessage("watch", []);
            }
            watching = nextMs !== undefined;
        },
        seen: (at) => {
            const sightings: LoopSighting[] = [];
            for (let got = receiveMessageOnPort(heard); got !== undefined; got = receiveMessageOnPort(heard)) {
                // SAFETY: only the witness's thread holds the other end, and a sighting is all it sends.
                const sighting = got.message as LoopSighting;
                if (sighting.at >= at) {
                    sightings.push(sighting);
                }
            }
            return sightings;
        },
        stop: () => {
            heard.close();
            void worker?.terminate();
            worker = undefined;
        },
    };
};
