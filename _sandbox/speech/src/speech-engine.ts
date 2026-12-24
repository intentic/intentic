import { type ChildProcess, fork } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { SpeechEngine } from "@intentic/sandbox-contract/schemas/speech";
import type { EmbedderSpec } from "./speaker-embedding.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import type { StreamHeard, VadSpec } from "./speech-vad.js";
import type { WorkerAnswer, WorkerAsk } from "./speech-worker.js";

// The daemon's side of the speech process (speech-worker.ts). A process of its own rather than a worker thread for
// three reasons: a loaded model holds about a gigabyte that only an exit reliably hands back to the box, sherpa-onnx
// brings an ONNX Runtime of its own that should not share an address space with the one OCR loads, and a native crash
// in either takes down only this. Started by the first phrase or `load`, and stopped after IDLE_MS without one, or after
// SHORT_IDLE_MS while memory is short; the next phrase starts it again in a few seconds. An open listener's stream keeps
// it up however long it is quiet.
//
// ONE THING AT A TIME, A PERSON FIRST (2026-12-01). The process works through its asks in order, so a phrase someone is
// waiting on would queue behind a listener's backlog if both went straight in. A `person` ask (dictation) goes at once,
// as it always did; a `background` one (a listener's phrase or voice) waits until nothing a person asked is in hand, and
// only one is ever out at a time, so a phrase waits behind at most one of them. A listener's detector pushes go at once:
// each is a few milliseconds of work.

const IDLE_MS = 10 * 60_000;
/* AN IDLE MODEL GIVES WAY TO SHORT MEMORY (2026-11-26). On the owner's laptop, its memory nearly gone, this process held
   856 MB for ten minutes after a hover over the mic that never became a phrase. While the sandbox or its host is short
   (`short`, the daemon's own reading of its room), an idle process is stopped after this instead; the rest of the time
   the ten minutes stand, so a person who pauses between phrases does not pay a reload. */
const SHORT_IDLE_MS = 2 * 60_000;
// The tail of the process's stderr kept for the log line when it dies: ONNX Runtime explains itself there.
const STDERR_KEPT = 4_000;

/** Who is waiting on an ask: a `person` (dictation, sent at once) or nobody in particular (a listener, sent when free). */
export type SpeechPriority = "person" | "background";

/** A listener's stream through the voice activity detector, in the process. Samples are 16 kHz offsets into the stream. */
export interface VadStream {
    readonly push: (at: number, samples: Float32Array) => Promise<StreamHeard>;
    readonly tick: (at: number, silence: number) => Promise<StreamHeard>;
    readonly close: () => void;
}

export interface SpeechProcess {
    readonly load: (spec: RecognizerSpec) => Promise<void>;
    readonly decode: (spec: RecognizerSpec, samples: Float32Array, priority?: SpeechPriority) => Promise<string>;
    // A voice to its embedding (speaker-embedding.ts), behind every phrase: only a listener asks.
    readonly embed: (spec: EmbedderSpec, samples: Float32Array) => Promise<Float32Array>;
    // Opens a stream through the detector; it holds the process up until it is closed.
    readonly stream: (spec: VadSpec) => VadStream;
    // In memory now, so its next phrase is heard without a load first.
    readonly loaded: (engine: SpeechEngine) => boolean;
    // Something is being heard, measured or loaded right now, or waits to be: what a running guess yields to.
    readonly busy: () => boolean;
    // A listener's stream is open, whether or not anyone is speaking into it now.
    readonly listening: () => boolean;
    readonly close: () => void;
}

export interface SpeechProcessDeps {
    readonly log: (message: string) => void;
    // Told when what is in memory changes: a model loaded, or the process stopped.
    readonly onChange?: () => void;
    readonly idleMs?: number;
    // Whether memory is short right now: an idle process is then stopped after `shortIdleMs` rather than `idleMs`.
    // Without it, the full wait always stands.
    readonly short?: (() => Promise<boolean>) | undefined;
    readonly shortIdleMs?: number;
    // The process to talk to; a test hands it a fake.
    readonly spawn?: () => ChildProcess;
}

/** Whether memory reads short now; a reading that cannot be taken is no shortage, the way the daemon's room fails open. */
export const shortNow = async (short: SpeechProcessDeps["short"]): Promise<boolean> =>
    // allow(silent-catch): a memory reading that fails measures nothing, and nothing measured is never short.
    (await short?.().catch(() => false)) === true;

// The worker beside this file, through tsx when this runs from source under node; bun runs TypeScript itself.
const spawnWorker = (): ChildProcess => {
    const source = import.meta.url.endsWith(".ts");
    const entry = fileURLToPath(new URL(source ? "./speech-worker.ts" : "./speech-worker.js", import.meta.url));
    const execArgv = source && process.versions["bun"] === undefined ? ["--import", createRequire(import.meta.url).resolve("tsx")] : [];
    return fork(entry, [], { execArgv, serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"] });
};

interface IdleClock {
    // A spell begins: the process answered its last ask and has nothing in hand.
    readonly arm: () => void;
    // The spell is over: something was asked, or the process stopped.
    readonly cancel: () => void;
}

// The idle spell's clock. It looks every `shortIdleMs`, stopping the process once memory reads short, and at `idleMs`
// whatever memory says.
const idleClock = (
    { log, idleMs = IDLE_MS, short, shortIdleMs = SHORT_IDLE_MS }: Pick<SpeechProcessDeps, "log" | "idleMs" | "short" | "shortIdleMs">,
    idle: () => boolean,
    stop: () => void,
): IdleClock => {
    const step = short === undefined ? idleMs : Math.min(shortIdleMs, idleMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Which spell a look belongs to: one still waiting on the memory reading when the spell ends speaks for nobody.
    let spell = 0;
    const cancel = (): void => {
        clearTimeout(timer);
        spell += 1;
    };
    const arm = (): void => {
        cancel();
        const mine = spell;
        const still = (): boolean => mine === spell && idle();
        let waited = 0;
        const wait = (): void => {
            const next = Math.min(step, idleMs - waited);
            // allow(product-polling): only while an idle model process holds memory, at most idleMs / shortIdleMs looks; the
            // daemon's room is a reading it offers no push for, and the next phrase ends the spell at once.
            timer = setTimeout(() => void look(next), next);
            timer.unref?.();
        };
        const look = async (slept: number): Promise<void> => {
            waited += slept;
            if (!still()) {
                return;
            }
            const reason = waited >= idleMs ? "idle" : (await shortNow(short)) ? "short" : undefined;
            if (!still()) {
                return;
            }
            if (reason === undefined) {
                wait();
                return;
            }
            log(
                reason === "idle"
                    ? "speech process idle, stopping it to free its memory"
                    : "speech process idle while memory is short, stopping it early to free its memory",
            );
            stop();
        };
        wait();
    };
    return { arm, cancel };
};

type Answered = Extract<WorkerAnswer, { readonly ok: true }>;

const textOf = (answer: Answered): string => {
    if (!("text" in answer)) {
        throw new Error("the speech process answered a phrase with something else");
    }
    return answer.text;
};
const heardOf = (answer: Answered): StreamHeard => {
    if (!("heard" in answer)) {
        throw new Error("the speech process answered a stream's samples with something else");
    }
    return answer.heard;
};
const embeddingOf = (answer: Answered): Float32Array => {
    if (!("embedding" in answer)) {
        throw new Error("the speech process answered a voice with something else");
    }
    return answer.embedding;
};

// Asks that are work (a phrase, a voice, a load) rather than a stream's detector pushes: what `busy` counts.
const isWork = (ask: WorkerAsk): boolean => ask.kind === "load" || ask.kind === "decode" || ask.kind === "embed";

type Ask = (build: (id: number) => WorkerAsk) => Promise<Answered>;

interface PersonFirst {
    readonly ask: (priority: SpeechPriority, build: (id: number) => WorkerAsk) => Promise<Answered>;
    // Background asks not sent yet.
    readonly waiting: () => number;
    // Refuses every background ask not sent yet: the process is being stopped.
    readonly refuse: (error: Error) => void;
}

// The order asks go to the process in (the header's ONE THING AT A TIME): a person's at once, a background one when
// nothing a person asked is out and no other background ask is.
const personFirst = (unsafeAsk: Ask): PersonFirst => {
    // A process that cannot even be started throws where it is asked for: as a rejection, so the counts below still settle.
    const ask: Ask = (build) => {
        try {
            return unsafeAsk(build);
        } catch (error) {
            return Promise.reject(error instanceof Error ? error : new Error(String(error)));
        }
    };
    const waiting: { readonly send: () => void; readonly reject: (error: Error) => void }[] = [];
    let backgroundOut = false;
    let personOut = 0;
    const dispatch = (): void => {
        if (personOut > 0 || backgroundOut) {
            return;
        }
        const next = waiting.shift();
        if (next !== undefined) {
            backgroundOut = true;
            next.send();
        }
    };
    return {
        ask: (priority, build) => {
            if (priority === "person") {
                personOut += 1;
                return ask(build).finally(() => {
                    personOut -= 1;
                    dispatch();
                });
            }
            return new Promise<Answered>((resolve, reject) => {
                const send = (): void =>
                    void ask(build)
                        .then(resolve, reject)
                        .finally(() => {
                            backgroundOut = false;
                            dispatch();
                        });
                waiting.push({ send, reject });
                dispatch();
            });
        },
        waiting: () => waiting.length,
        refuse: (error) => {
            for (const queued of waiting.splice(0)) {
                queued.reject(error);
            }
        },
    };
};

interface StreamTable {
    readonly open: (spec: VadSpec) => VadStream;
    readonly count: () => number;
    // A new process has none of them open.
    readonly forget: () => void;
}

// The listeners' streams: each re-opened, before its next push, in a process that has not seen it (a fresh one, after
// the last died). `live` says whether a process is up to tell a closed stream to; `idle` re-arms the idle clock.
const streamTable = (ask: Ask, live: () => boolean, idle: () => void): StreamTable => {
    const streams = new Map<number, VadSpec>();
    let opened = new Set<number>();
    let nextStream = 0;
    const streamAsk = (stream: number, build: (id: number) => WorkerAsk): Promise<StreamHeard> => {
        const spec = streams.get(stream);
        if (spec === undefined) {
            return Promise.reject(new Error("the speech stream is closed"));
        }
        // A stream is new to a process that is down (the next ask starts a fresh one) as much as to one that never saw it.
        const first = !live() || !opened.has(stream);
        // The open goes first, so it starts the process if it is down and the push behind it finds the stream there.
        const heard = first ? ask((id) => ({ id, kind: "open", stream, spec })) : undefined;
        opened.add(stream);
        // allow(silent-catch): an open that fails is told to every push to the stream (speech-worker.ts), which its listener hears.
        void heard?.catch(() => undefined);
        return ask(build).then(heardOf);
    };
    return {
        open: (spec) => {
            const stream = nextStream++;
            streams.set(stream, spec);
            return {
                push: (at, samples) => streamAsk(stream, (id) => ({ id, kind: "push", stream, at, samples })),
                tick: (at, silence) => streamAsk(stream, (id) => ({ id, kind: "tick", stream, at, silence })),
                close: () => {
                    if (!streams.delete(stream)) {
                        return;
                    }
                    if (live() && opened.delete(stream)) {
                        // allow(silent-catch): a stream closed in a process that is going away is closed all the same.
                        void ask((id) => ({ id, kind: "close", stream })).catch(() => undefined);
                    } else {
                        idle();
                    }
                },
            };
        },
        count: () => streams.size,
        forget: () => {
            opened = new Set();
        },
    };
};

// Why the process is gone, with the last it wrote.
const goneError = (reason: string, stderr: string): Error =>
    new Error(`the speech process ${reason}${stderr === "" ? "" : `: ${stderr.split("\n").slice(-3).join(" | ")}`}`);

export const createSpeechProcess = (deps: SpeechProcessDeps): SpeechProcess => {
    const { log, onChange, spawn = spawnWorker } = deps;
    let child: ChildProcess | undefined;
    let nextId = 0;
    const pending = new Map<number, { readonly work: boolean; readonly resolve: (answer: Answered) => void; readonly reject: (error: Error) => void }>();
    const inMemory = new Set<SpeechEngine>();

    const stop = (): void => {
        clock.cancel();
        const running = child;
        child = undefined;
        running?.kill();
        order.refuse(new Error("the speech process was stopped"));
        if (inMemory.size > 0) {
            inMemory.clear();
            onChange?.();
        }
    };
    const clock = idleClock(deps, () => pending.size === 0 && streams.count() === 0 && order.waiting() === 0 && child !== undefined, stop);

    const start = (): ChildProcess => {
        const spawned = spawn();
        streams.forget();
        let stderr = "";
        spawned.stderr?.on("data", (chunk: Buffer) => {
            stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT);
        });
        spawned.on("message", (answer: WorkerAnswer) => {
            const waiter = pending.get(answer.id);
            pending.delete(answer.id);
            if (answer.ok) {
                waiter?.resolve(answer);
            } else {
                waiter?.reject(new Error(answer.message));
            }
            clock.arm();
        });
        const gone = (reason: string): void => {
            if (child !== spawned) {
                return;
            }
            child = undefined;
            clock.cancel();
            const failure = goneError(reason, stderr.trim());
            if (pending.size > 0) {
                log(failure.message);
            }
            for (const waiter of pending.values()) {
                waiter.reject(failure);
            }
            pending.clear();
            if (inMemory.size > 0) {
                inMemory.clear();
                onChange?.();
            }
        };
        spawned.on("exit", (code, signal) => gone(signal === null ? `exited with code ${code}` : `was killed by ${signal}`));
        spawned.on("error", (error) => gone(`failed: ${error.message}`));
        return spawned;
    };

    const ask: Ask = (build) => {
        child ??= start();
        const id = nextId++;
        const running = child;
        const message = build(id);
        return new Promise<Answered>((resolve, reject) => {
            pending.set(id, { work: isWork(message), resolve, reject });
            clock.cancel();
            running.send(message, (error) => {
                if (error !== null && pending.delete(id)) {
                    reject(error);
                }
            });
        });
    };
    const order = personFirst(ask);
    const streams = streamTable(ask, () => child !== undefined, () => clock.arm());

    const remember = (engine: SpeechEngine): void => {
        if (!inMemory.has(engine)) {
            inMemory.add(engine);
            onChange?.();
        }
    };

    return {
        load: async (spec) => {
            if (inMemory.has(spec.engine) && child !== undefined) {
                return;
            }
            await order.ask("person", (id) => ({ id, kind: "load", spec }));
            remember(spec.engine);
        },
        decode: async (spec, samples, priority = "person") => {
            const text = textOf(await order.ask(priority, (id) => ({ id, kind: "decode", spec, samples })));
            remember(spec.engine);
            return text;
        },
        embed: async (spec, samples) => embeddingOf(await order.ask("background", (id) => ({ id, kind: "embed", spec, samples }))),
        stream: streams.open,
        loaded: (engine) => child !== undefined && inMemory.has(engine),
        busy: () => order.waiting() > 0 || [...pending.values()].some((waiter) => waiter.work),
        listening: () => streams.count() > 0,
        close: stop,
    };
};
