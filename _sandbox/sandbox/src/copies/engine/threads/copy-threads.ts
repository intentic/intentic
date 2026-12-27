import { Worker } from "node:worker_threads";
import { siblingModule } from "@intentic/base/worker-calls";
import type { FileToSend } from "../source/send-files.js";
import type { FileToTake, OddFile } from "../target/take-files.js";

// The copy threads (copy-worker.ts) from the daemon's side: a send as the stream of sealed frames its answer is, a take as
// one promise with its progress. Started when a copy moves bytes and let go once none does for a while.

export interface SendTask {
    readonly session: Uint8Array;
    readonly answering: string;
    readonly root: string;
    readonly files: readonly FileToSend[];
}

export interface TakeTask {
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    // The sealed ask.
    readonly body: string;
    readonly session: Uint8Array;
    readonly answering: string;
    readonly root: string;
    readonly files: readonly FileToTake[];
    // How long an answer may say nothing before it counts as gone.
    readonly quietMs: number;
}

export interface TakeProgress {
    readonly bytes: number;
    readonly files: number;
}

// The far side's answer: the files that came otherwise than their index said, or a status other than 200 with its words.
export type TakeResult = { readonly status: 200; readonly odd: readonly OddFile[] } | { readonly status: number; readonly text: string };

export type CopyThreadAsk =
    | { readonly id: number; readonly do: "send"; readonly task: SendTask }
    | { readonly id: number; readonly do: "take"; readonly task: TakeTask }
    | { readonly id: number; readonly do: "credit"; readonly frames: number }
    | { readonly id: number; readonly do: "stop" };

// Why a take or a send ended early: the answer stopped or was changed on the way, the network, or this sandbox's disk.
export interface CopyThreadFailure {
    readonly how: "cut" | "forged" | "network" | "disk";
    readonly message: string;
    // The disk's own errno.
    readonly code?: string | undefined;
}

export class CopyThreadError extends Error {
    readonly how: CopyThreadFailure["how"];
    readonly code: string | undefined;
    constructor({ how, message, code }: CopyThreadFailure) {
        super(message);
        this.name = "CopyThreadError";
        this.how = how;
        this.code = code;
    }
}

export type CopyThreadSaid =
    | { readonly id: number; readonly frame: Uint8Array }
    | { readonly id: number; readonly news: TakeProgress }
    | { readonly id: number; readonly done: unknown }
    | { readonly id: number; readonly failed: CopyThreadFailure };

export interface CopyThreads {
    readonly send: (task: SendTask, signal: AbortSignal) => ReadableStream<Uint8Array>;
    readonly take: (task: TakeTask, signal: AbortSignal, onProgress: (progress: TakeProgress) => void) => Promise<TakeResult>;
    readonly close: () => Promise<void>;
}

// How many threads copies use at most; a send and a take each hold one, more share the least busy.
const THREADS = 4;
const IDLE_MS = 30_000;
// Frames of one send on their way to the network at once: enough that reading the disk and sending overlap.
const AHEAD_FRAMES = 4;

interface Listener {
    readonly said: (said: CopyThreadSaid) => void;
    readonly crashed: (error: Error) => void;
}

interface Thread {
    readonly worker: Worker;
    readonly listeners: Map<number, Listener>;
    idle: ReturnType<typeof setTimeout> | undefined;
}

export const copyThreads = (size = THREADS): CopyThreads => {
    const threads: Thread[] = [];
    let nextId = 0;

    const drop = (thread: Thread, error: Error): void => {
        const at = threads.indexOf(thread);
        if (at !== -1) {
            threads.splice(at, 1);
        }
        clearTimeout(thread.idle);
        const waiting = [...thread.listeners.values()];
        thread.listeners.clear();
        for (const listener of waiting) {
            listener.crashed(error);
        }
    };

    const spawned = (): Thread => {
        const worker = new Worker(siblingModule(import.meta, "copy-worker"));
        const thread: Thread = { worker, listeners: new Map(), idle: undefined };
        worker.on("message", (said: CopyThreadSaid) => thread.listeners.get(said.id)?.said(said));
        worker.on("error", (error) => drop(thread, error instanceof Error ? error : new Error(String(error))));
        worker.on("exit", (code) => drop(thread, new Error(`a copy thread ended with code ${String(code)}`)));
        worker.unref();
        threads.push(thread);
        return thread;
    };

    // The least busy thread, or a new one while there is room for it, holding the process up only while it works.
    const taken = (): Thread => {
        const least = threads.toSorted((a, b) => a.listeners.size - b.listeners.size)[0];
        const thread = least !== undefined && (least.listeners.size === 0 || threads.length >= size) ? least : spawned();
        clearTimeout(thread.idle);
        thread.worker.ref();
        return thread;
    };

    const release = (thread: Thread, id: number): void => {
        thread.listeners.delete(id);
        if (thread.listeners.size > 0 || !threads.includes(thread)) {
            return;
        }
        thread.worker.unref();
        thread.idle = setTimeout(() => void thread.worker.terminate(), IDLE_MS);
        thread.idle.unref();
    };

    const tell = (thread: Thread, ask: CopyThreadAsk): void => thread.worker.postMessage(ask, []);

    const send: CopyThreads["send"] = (task, signal) => {
        const thread = taken();
        nextId += 1;
        const id = nextId;
        let ended = false;
        let cut = (): void => undefined;
        // Frames asked for and not here yet.
        let coming = 0;
        const ask = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
            const frames = (controller.desiredSize ?? 0) - coming;
            if (!ended && frames > 0) {
                coming += frames;
                tell(thread, { id, do: "credit", frames });
            }
        };
        const over = (): void => {
            ended = true;
            signal.removeEventListener("abort", cut);
            release(thread, id);
        };
        const stop = (): void => {
            if (!ended) {
                tell(thread, { id, do: "stop" });
                over();
            }
        };
        return new ReadableStream<Uint8Array>(
            {
                start: (controller) => {
                    const fail = (error: Error): void => {
                        if (!ended) {
                            over();
                            controller.error(error);
                        }
                    };
                    cut = () => {
                        if (!ended) {
                            stop();
                            // Without its last frame it reads as cut at the other end, if anyone still listens.
                            controller.close();
                        }
                    };
                    thread.listeners.set(id, {
                        crashed: fail,
                        said: (said) => {
                            if (ended) {
                                return;
                            }
                            if ("frame" in said) {
                                coming -= 1;
                                controller.enqueue(said.frame);
                            } else if ("done" in said) {
                                over();
                                controller.close();
                            } else if ("failed" in said) {
                                fail(new CopyThreadError(said.failed));
                            }
                        },
                    });
                    tell(thread, { id, do: "send", task });
                    signal.addEventListener("abort", cut, { once: true });
                    if (signal.aborted) {
                        cut();
                    }
                },
                // Called whenever the queue has room: at the start, and as the network takes each frame.
                pull: ask,
                cancel: stop,
            },
            { highWaterMark: AHEAD_FRAMES },
        );
    };

    const take: CopyThreads["take"] = (task, signal, onProgress) =>
        new Promise<TakeResult>((resolve, reject) => {
            if (signal.aborted) {
                reject(signal.reason);
                return;
            }
            const thread = taken();
            nextId += 1;
            const id = nextId;
            const stop = (): void => tell(thread, { id, do: "stop" });
            const over = (): void => {
                signal.removeEventListener("abort", stop);
                release(thread, id);
            };
            thread.listeners.set(id, {
                crashed: (error) => {
                    signal.removeEventListener("abort", stop);
                    reject(error);
                },
                said: (said) => {
                    if ("news" in said) {
                        onProgress(said.news);
                    } else if ("done" in said) {
                        over();
                        // SAFETY: what the worker's `take` answers, crossed by structured clone.
                        resolve(said.done as TakeResult);
                    } else if ("failed" in said) {
                        over();
                        reject(signal.aborted ? signal.reason : new CopyThreadError(said.failed));
                    }
                },
            });
            signal.addEventListener("abort", stop, { once: true });
            tell(thread, { id, do: "take", task });
        });

    return {
        send,
        take,
        close: async () => {
            await Promise.all(threads.splice(0).map(async (thread) => thread.worker.terminate()));
        },
    };
};
