import { parentPort } from "node:worker_threads";
import { errnoCode, errorMessage } from "@intentic/base/errors";
import { chunksOf } from "@intentic/base/web-stream";
import { blocksOf } from "../source/send-files.js";
import { filesTaker } from "../target/take-files.js";
import { frameOpener, frameSealer, StreamBrokenError, streamKey, streamSalt } from "../wire/frames.js";
import type { CopyThreadAsk, CopyThreadFailure, CopyThreadSaid, SendTask, TakeTask } from "./copy-threads.js";

// A copy thread: reads, compresses and seals files on the sandbox copied from, and fetches, opens and writes them on the
// one copied to. None of it touches the daemon's own loop, which only passes the sealed frames of a send along, so a copy
// of two gigabytes or of fifty thousand files leaves every terminal and stream as quick as before.

const port = parentPort;
if (port === null) {
    throw new Error("the copy worker requires a parent port");
}

const say = (said: CopyThreadSaid, transfer: ArrayBuffer[] = []): void => port.postMessage(said, transfer);

interface Running {
    // Frames of a send the daemon has room for.
    credit: number;
    wake: (() => void) | undefined;
    readonly stopping: AbortController;
}

const running = new Map<number, Running>();

const credited = async (run: Running): Promise<void> => {
    while (run.credit === 0 && !run.stopping.signal.aborted) {
        await new Promise<void>((resolve) => {
            run.wake = resolve;
        });
        run.wake = undefined;
    }
    run.credit -= 1;
};

const send = async (id: number, task: SendTask, run: Running): Promise<void> => {
    const salt = streamSalt();
    const sealer = frameSealer(streamKey(task.session, salt, task.answering));
    const give = async (frame: Buffer): Promise<void> => {
        await credited(run);
        // SAFETY: every frame is allocated by itself (frames.ts `seal`), never a view into Node's shared pool.
        say({ id, frame }, [frame.buffer as ArrayBuffer]);
    };
    const blocks = blocksOf(task.root, task.files);
    try {
        // A copy: the salt sits in Node's shared pool, which cannot be handed over.
        await give(Buffer.from(new Uint8Array(salt).buffer));
        for (const block of blocks) {
            if (run.stopping.signal.aborted) {
                return;
            }
            await give(sealer.frame(block.bytes, block.packed));
        }
        await give(sealer.last());
    } finally {
        blocks.return();
    }
};

const PROGRESS_MS = 100;

// The disk's own trouble, told apart from the network's: one ends the item, the other only this try.
class DiskTrouble extends Error {
    constructor(readonly under: unknown) {
        super(errorMessage(under));
    }
}

const onDisk = <T>(work: () => T): T => {
    try {
        return work();
    } catch (error) {
        throw error instanceof StreamBrokenError ? error : new DiskTrouble(error);
    }
};

const failureOf = (error: unknown): CopyThreadFailure => {
    if (error instanceof StreamBrokenError) {
        return { how: error.how, message: error.message };
    }
    return error instanceof DiskTrouble
        ? { how: "disk", message: error.message, code: errnoCode(error.under) }
        : { how: "network", message: errorMessage(error) };
};

const take = async (id: number, task: TakeTask, run: Running): Promise<unknown> => {
    // Set back on every chunk: an answer that stops arriving is a sandbox that stopped answering.
    const quiet = setTimeout(() => run.stopping.abort(new DOMException("nothing arrived for a while", "TimeoutError")), task.quietMs);
    try {
        const response = await fetch(task.url, {
            method: "POST",
            headers: { "content-type": "application/json", ...task.headers },
            body: task.body,
            redirect: "error",
            signal: run.stopping.signal,
        });
        if (response.status !== 200 || response.body === null) {
            return { status: response.status, text: (await response.text()).slice(0, 4000) };
        }
        const opener = frameOpener((salt) => streamKey(task.session, salt, task.answering));
        const taker = onDisk(() => filesTaker(task.root, task.files));
        let said = 0;
        const progress = (): void => say({ id, news: { bytes: taker.bytes(), files: taker.files() } });
        try {
            for await (const chunk of chunksOf(response.body)) {
                quiet.refresh();
                for (const body of opener.push(chunk)) {
                    onDisk(() => taker.write(body));
                }
                if (Date.now() - said > PROGRESS_MS) {
                    said = Date.now();
                    progress();
                }
            }
            opener.end();
            const odd = taker.end();
            progress();
            return { status: 200, odd };
        } finally {
            taker.close();
        }
    } finally {
        clearTimeout(quiet);
    }
};

port.on("message", (ask: CopyThreadAsk) => {
    const run = running.get(ask.id);
    if (ask.do === "credit" || ask.do === "stop") {
        if (run !== undefined) {
            if (ask.do === "credit") {
                run.credit += ask.frames;
            } else {
                run.stopping.abort();
            }
            run.wake?.();
        }
        return;
    }
    const started: Running = { credit: 0, wake: undefined, stopping: new AbortController() };
    running.set(ask.id, started);
    const work = ask.do === "send" ? send(ask.id, ask.task, started) : take(ask.id, ask.task, started);
    work.then(
        (value) => say({ id: ask.id, done: value }),
        (error: unknown) => say({ id: ask.id, failed: failureOf(error) }),
    ).finally(() => running.delete(ask.id));
});
