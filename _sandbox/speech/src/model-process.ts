import { type ChildProcess, fork } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// The daemon's side of a process that holds models in memory: dictation's (speech-engine.ts) and the voices'
// (voice/voice-process.ts), which say why each is a process of its own. Started by the first ask and stopped after IDLE_MS
// without one, or after SHORT_IDLE_MS while memory is short; the next ask starts it again in a few seconds. An answer finds
// its asker by id, and a process that dies fails everyone still waiting on it.

const IDLE_MS = 10 * 60_000;
/* AN IDLE MODEL GIVES WAY TO SHORT MEMORY (2026-11-26). On the owner's laptop, its memory nearly gone, the speech process
   held 856 MB for ten minutes after a hover over the mic that never became a phrase. While the sandbox or its host is short
   (`short`, the daemon's own reading of its room), an idle process is stopped after this instead; the rest of the time
   the ten minutes stand, so a person who pauses between phrases does not pay a reload. */
const SHORT_IDLE_MS = 2 * 60_000;
// The tail of the process's stderr kept for the log line when it dies: ONNX Runtime explains itself there.
const STDERR_KEPT = 4_000;

/** What a worker is asked: the ask itself, under the id its answer comes back with. */
export type WorkerAskOf<Ask> = Ask & { readonly id: number };
export type WorkerAnswerOf<Said> = { readonly id: number; readonly ok: true; readonly said: Said } | { readonly id: number; readonly ok: false; readonly message: string };

export interface ModelProcess<Ask, Said> {
    readonly ask: (ask: Ask) => Promise<Said>;
    /** Asks not answered yet. */
    readonly pending: () => readonly Ask[];
    /** A model is in memory now, so its next ask is answered without a load first. */
    readonly loaded: (model: string) => boolean;
    /** Notes that an ask loaded a model, or found it loaded. */
    readonly holds: (model: string) => void;
    /** What kept an idle process up (`held`) is gone: its idle spell begins. */
    readonly rest: () => void;
    /** Ends the process and fails whatever it had not answered. */
    readonly stop: () => void;
}

export interface ModelProcessDeps {
    readonly log: (message: string) => void;
    // Told when what is in memory changes: a model loaded, or the process stopped.
    readonly onChange?: (() => void) | undefined;
    readonly idleMs?: number;
    // Whether memory is short right now: an idle process is then stopped after `shortIdleMs` rather than `idleMs`.
    // Without it, the full wait always stands.
    readonly short?: (() => Promise<boolean>) | undefined;
    readonly shortIdleMs?: number;
    // The process to talk to; a test hands it a fake.
    readonly spawn?: () => ChildProcess;
}

interface ModelProcessKind {
    // What its log lines and errors call it.
    readonly name: "speech" | "voice";
    // The worker's module, without its extension.
    readonly worker: URL;
    // Whether something besides an unanswered ask keeps the process up.
    readonly held?: () => boolean;
    // Told when the process is gone, stopped or dead: nothing opened in it is open any more.
    readonly ended?: () => void;
}

/** Whether memory reads short now; a reading that cannot be taken is no shortage, the way the daemon's room fails open. */
export const shortNow = async (short: ModelProcessDeps["short"]): Promise<boolean> =>
    // allow(silent-catch): a memory reading that fails measures nothing, and nothing measured is never short.
    (await short?.().catch(() => false)) === true;

// The worker, through tsx when this runs from source under node; bun runs TypeScript itself.
const forkWorker = (worker: URL): ChildProcess => {
    const source = import.meta.url.endsWith(".ts");
    const execArgv = source && process.versions["bun"] === undefined ? ["--import", createRequire(import.meta.url).resolve("tsx")] : [];
    return fork(`${fileURLToPath(worker)}${source ? ".ts" : ".js"}`, [], { execArgv, serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"] });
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
    { idleMs = IDLE_MS, short, shortIdleMs = SHORT_IDLE_MS }: ModelProcessDeps,
    idle: () => boolean,
    stop: (reason: "idle" | "short") => void,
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
            // daemon's room is a reading it offers no push for, and the next ask ends the spell at once.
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
            stop(reason);
        };
        wait();
    };
    return { arm, cancel };
};

export const createModelProcess = <Ask extends object, Said>(
    deps: ModelProcessDeps,
    { name, worker, held = () => false, ended }: ModelProcessKind,
): ModelProcess<Ask, Said> => {
    const { log, onChange, spawn = () => forkWorker(worker) } = deps;
    let child: ChildProcess | undefined;
    let nextId = 0;
    const pending = new Map<number, { readonly ask: Ask; readonly resolve: (said: Said) => void; readonly reject: (error: Error) => void }>();
    const inMemory = new Set<string>();

    // The process is gone: nobody is answered any more, and nothing is in memory.
    const over = (failure: Error): void => {
        child = undefined;
        clock.cancel();
        ended?.();
        for (const waiter of pending.values()) {
            waiter.reject(failure);
        }
        pending.clear();
        if (inMemory.size > 0) {
            inMemory.clear();
            onChange?.();
        }
    };
    const stop = (): void => {
        const running = child;
        over(new Error(`the ${name} process was stopped`));
        running?.kill();
    };
    const clock = idleClock(
        deps,
        () => pending.size === 0 && !held() && child !== undefined,
        (reason) => {
            log(`${name} process idle${reason === "idle" ? ", stopping it" : " while memory is short, stopping it early"} to free its memory`);
            stop();
        },
    );

    const start = (): ChildProcess => {
        const spawned = spawn();
        let stderr = "";
        spawned.stderr?.on("data", (chunk: Buffer) => {
            stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT);
        });
        spawned.on("message", (answer: WorkerAnswerOf<Said>) => {
            const waiter = pending.get(answer.id);
            pending.delete(answer.id);
            if (answer.ok) {
                waiter?.resolve(answer.said);
            } else {
                waiter?.reject(new Error(answer.message));
            }
            clock.arm();
        });
        const gone = (reason: string): void => {
            if (child !== spawned) {
                return;
            }
            const wrote = stderr.trim();
            const failure = new Error(`the ${name} process ${reason}${wrote === "" ? "" : `: ${wrote.split("\n").slice(-3).join(" | ")}`}`);
            if (pending.size > 0) {
                log(failure.message);
            }
            over(failure);
        };
        spawned.on("exit", (code, signal) => gone(signal === null ? `exited with code ${code}` : `was killed by ${signal}`));
        spawned.on("error", (error) => gone(`failed: ${error.message}`));
        return spawned;
    };

    return {
        ask: async (ask) => {
            const running = (child ??= start());
            const id = nextId++;
            return await new Promise<Said>((resolve, reject) => {
                pending.set(id, { ask, resolve, reject });
                clock.cancel();
                running.send({ ...ask, id }, (error) => {
                    if (error !== null && pending.delete(id)) {
                        reject(error);
                    }
                });
            });
        },
        pending: () => [...pending.values()].map(({ ask }) => ask),
        loaded: (model) => inMemory.has(model),
        holds: (model) => {
            if (!inMemory.has(model)) {
                inMemory.add(model);
                onChange?.();
            }
        },
        rest: clock.arm,
        stop,
    };
};
