import { type ChildProcess, fork } from "node:child_process";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { within } from "@intentic/base/async";
import { type FromThread, START_ENV, type ThreadStart, TOLD, type ToThread } from "./thread-wire.js";

// One place extensions run: a thread of this process, or a process of its own for code that may not share one. It
// starts, carries messages and ends; what an end means for whoever was in it is the host's (thread-host.ts).

export type RoomKind = "thread" | "process";

// How it ended without being asked to.
export interface RoomEnd {
    readonly memory: boolean;
    readonly detail: string;
}

export interface RoomOptions {
    readonly kind: RoomKind;
    readonly name: string;
    // Whether more than one extension runs in it.
    readonly shared: boolean;
    // What V8 may hold for it before it ends that thread, and no other.
    readonly limitMb: number;
    readonly host: ThreadStart["host"];
    // Where its socket goes: a directory only this user reads.
    readonly dir: string;
    readonly said: (message: FromThread) => void;
    readonly over: (end: RoomEnd) => void;
}

export interface Room {
    readonly name: string;
    readonly shared: boolean;
    readonly kind: RoomKind;
    readonly limitMb: number;
    readonly socket: string;
    // The thread behind it, for whoever watches it; a process has none.
    readonly worker: Worker | undefined;
    // The number of the unit inside a call that stops the thread, 0 for none (blocking-calls.ts).
    readonly inside: () => number;
    // The number of the only unit with a request under way in it, 0 for none and for several. The thread's own count: one that
    // was sent and never read, as every one is once the thread stands still, is nobody's doing.
    readonly atWork: () => number;
    readonly send: (message: ToThread) => void;
    // Whether it is truly over, which a thread told to end inside a native call is not yet.
    readonly gone: () => boolean;
    // Every unit let go of first, under their deadlines; ended either way once `endMs` is up.
    readonly end: () => Promise<void>;
    // At once. A thread inside a native call goes only when that call returns, and runs nothing after it.
    readonly kill: () => void;
}

// Past the deadlines an extension's deactivate and a process's stop have (2.5 s each, side by side).
const END_MS = 3_000;
// V8 keeps young objects in up to three spaces of this size. Its own default let an idle thread hold twice the memory.
const YOUNG_MB = 4;

const ENTRY = fileURLToPath(new URL(`./backend-thread${extname(import.meta.url)}`, import.meta.url));
let opened = 0;

const outOfMemory = (error: Error & { readonly code?: string }): boolean => error.code === "ERR_WORKER_OUT_OF_MEMORY";

export const openRoom = (options: RoomOptions): Room => {
    opened += 1;
    const socket = join(options.dir, `${String(opened)}.sock`);
    const told = options.kind === "thread" ? new SharedArrayBuffer(Object.keys(TOLD).length * Int32Array.BYTES_PER_ELEMENT) : undefined;
    const slots = told === undefined ? undefined : new Int32Array(told);
    const read = (slot: number): number => (slots === undefined ? 0 : Atomics.load(slots, slot));
    const start: ThreadStart = { socket, host: options.host, sharesProcess: options.kind === "thread", shared: options.shared, told };
    let ending = false;
    const gone = Promise.withResolvers<void>();
    // An out of memory thread says `error` and then `exit`: the first word on it is the one that counts.
    let ended = false;
    const over = (end: RoomEnd): void => {
        gone.resolve();
        if (!ended) {
            ended = true;
            if (!ending) {
                options.over(end);
            }
        }
    };
    const thread = (): { readonly worker: Worker; readonly send: Room["send"]; readonly kill: () => void } => {
        const worker = new Worker(ENTRY, {
            name: options.name,
            workerData: start,
            resourceLimits: { maxOldGenerationSizeMb: options.limitMb, maxYoungGenerationSizeMb: YOUNG_MB },
        });
        worker.on("message", options.said);
        worker.on("error", (error: Error) => over({ memory: outOfMemory(error), detail: error.message }));
        worker.on("exit", (code) => over({ memory: false, detail: `its thread ended (${String(code)})` }));
        return { worker, send: (message) => worker.postMessage(message, []), kill: () => void worker.terminate() };
    };
    const child = (): { readonly worker?: undefined; readonly send: Room["send"]; readonly kill: () => void } => {
        const forked: ChildProcess = fork(ENTRY, [], {
            env: { ...process.env, [START_ENV]: JSON.stringify(start) },
            execArgv: [...process.execArgv, `--max-old-space-size=${String(options.limitMb)}`],
            stdio: ["ignore", "inherit", "inherit", "ipc"],
        });
        // SAFETY: the child is this build's own program, which sends nothing else.
        forked.on("message", (message) => options.said(message as FromThread));
        forked.on("error", (error) => over({ memory: false, detail: error.message }));
        forked.on("exit", (code, signal) => over({ memory: false, detail: `its process ended (${signal ?? String(code)})` }));
        // A send to a child that died first is answered by its exit.
        return { send: (message) => void forked.send(message, () => undefined), kill: () => void forked.kill("SIGKILL") };
    };
    const { worker, send, kill } = options.kind === "thread" ? thread() : child();
    return {
        name: options.name,
        shared: options.shared,
        kind: options.kind,
        limitMb: options.limitMb,
        socket,
        worker,
        gone: () => ended,
        inside: () => read(TOLD.inside),
        atWork: () => read(TOLD.atWork),
        send,
        end: async () => {
            ending = true;
            send({ ask: "end" });
            await within(gone.promise, END_MS, undefined);
            kill();
        },
        kill: () => {
            ending = true;
            kill();
        },
    };
};
