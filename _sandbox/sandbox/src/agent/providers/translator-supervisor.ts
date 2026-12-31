import type { Readable } from "node:stream";
import { createBackoff, within } from "@intentic/base/async";
import type { Logger } from "pino";
import { noteEngineServing, type ResolvedEngine } from "../../engines/engine-resolve.js";
import { outputTail } from "../../runtimes/stdio/child-output.js";

// Keeps one CLIProxyAPI process alive on whichever copy the engine store selects. The binary is resolved once per
// spawn, so an Environment-card update or revert used to leave the old copy serving until the process died on its own
// while the card already named the new one. The swap check retires a proxy whose copy is no longer the selected one,
// but only while no turn is running: a restart cuts every routed request in flight. The owner's own press on the
// Environment card does not wait for that (swapNow): with agents always at work it could wait for hours while the card
// kept offering an Update the store had already done.

// Restart backoff: 10s doubling to 5min; a run past a minute resets the ladder (createBackoff).
const RESTART_LADDER = { floorMs: 10_000, capMs: 300_000, stableMs: 60_000 } as const;

// The tail of the proxy's output kept per run, enough to carry a Go panic or a bind error into the exit log.
const OUTPUT_TAIL_CHARS = 2_048;

// How long an owner's swap waits for the new proxy to be up before answering anyway; the card hears it land on the feed.
const SWAP_WAIT_MS = 15_000;

// The copy to run, with the binary it resolves to (the store's, the image's on PATH, or the bare name).
export type TranslatorCopy = ResolvedEngine & { readonly binary: string };

// What the supervisor touches of a spawned proxy; a ChildProcess is one.
export interface TranslatorProcess {
    readonly stdout: Readable | null;
    readonly stderr: Readable | null;
    kill(signal?: NodeJS.Signals | number): boolean;
    on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
}

export interface TranslatorSupervisorDeps {
    readonly resolve: () => Promise<TranslatorCopy>;
    // Writes the proxy's config and spawns it on this binary.
    readonly spawn: (binary: string) => Promise<TranslatorProcess>;
    // Whether a turn is running anywhere on this daemon; any of them may be talking to the proxy.
    readonly busy: () => boolean;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Seam for a suite; defaults to the real timer.
    readonly schedule?: (fn: () => void, ms: number) => void;
}

export interface TranslatorSupervisor {
    readonly start: () => Promise<void>;
    // Retires the running proxy when its copy is no longer the selected one and nothing is mid-turn; the exit handler
    // respawns it at once on the selected copy. Answers whether it did.
    readonly swapIfStale: () => Promise<boolean>;
    // The same on the owner's word (an Update or revert on the Environment card), turns or not: a routed request in
    // flight is cut and its harness retries it. Answers once the proxy is up on the selected copy, or after
    // SWAP_WAIT_MS where the old one is slow to go.
    readonly swapNow: () => Promise<boolean>;
}

export const superviseTranslator = (deps: TranslatorSupervisorDeps): TranslatorSupervisor => {
    const { logger } = deps;
    const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms).unref());
    const ladder = createBackoff(RESTART_LADDER);
    let child: TranslatorProcess | undefined;
    let runningBinary: string | undefined;
    let swapping = false;
    // Settles a deliberate swap's respawn, once the new proxy is up or its start has failed.
    let respawned: (() => void) | undefined;

    const start = async (): Promise<void> => {
        const copy = await deps.resolve();
        const startedAt = Date.now();
        // The proxy logs its exit reason on stdout, not stderr; both streams are captured, in order.
        const output = outputTail(OUTPUT_TAIL_CHARS);
        // Before it is spawned, which reads the endpoints first: one added from here on is pushed to it once it listens
        // (endpoint-translator.ts), where a proxy that is not up is left to read it as it starts.
        noteEngineServing("translator", copy);
        const spawned = await deps.spawn(copy.binary).catch((error: unknown) => {
            noteEngineServing("translator", undefined);
            throw error;
        });
        child = spawned;
        runningBinary = copy.binary;
        output.follow(spawned.stdout);
        output.follow(spawned.stderr);
        spawned.on("exit", (code) => {
            child = undefined;
            runningBinary = undefined;
            noteEngineServing("translator", undefined);
            const restart = (): Promise<void> => start().catch((error) => logger.warn({ err: error }, "translator restart failed"));
            if (swapping) {
                // Deliberate, so neither a crash nor a step up the backoff ladder.
                swapping = false;
                const landed = respawned;
                respawned = undefined;
                void restart().finally(() => landed?.());
                return;
            }
            const restartInMs = ladder.next(Date.now() - startedAt);
            logger.warn({ code, output: output.text().trim(), restartInMs }, "translator: cli-proxy-api exited, restarting");
            schedule(() => void restart(), restartInMs);
        });
    };

    // Answers the respawn to wait for, or undefined when the proxy was left running. Boxed: an async function answering a
    // promise answers what it settles to.
    const retire = async (owner: boolean): Promise<{ readonly landed: Promise<void> } | undefined> => {
        const held = (): boolean => swapping || (!owner && deps.busy());
        if (child === undefined || held()) {
            return undefined;
        }
        const selected = await deps.resolve();
        // Asked again after the await: the proxy may have exited, or a turn started, meanwhile.
        const current = child;
        if (current === undefined || held() || selected.binary === runningBinary) {
            return undefined;
        }
        swapping = true;
        // Set before the signal: a child can exit inside kill() itself.
        const landed = new Promise<void>((resolve) => {
            respawned = resolve;
        });
        logger.info({ from: runningBinary, to: selected.binary, when: owner ? "owner asked" : "idle" }, "translator: restarting onto the selected engine version");
        current.kill("SIGTERM");
        return { landed };
    };

    const swapIfStale = async (): Promise<boolean> => (await retire(false)) !== undefined;

    const swapNow = async (): Promise<boolean> => {
        const retired = await retire(true);
        if (retired === undefined) {
            return false;
        }
        await within(retired.landed, SWAP_WAIT_MS, undefined, { unref: true });
        return true;
    };

    return { start, swapIfStale, swapNow };
};

export interface SwapTriggers {
    // The first start: a pointer moved while it was still on its way to a running proxy (its copy resolved, its spawn
    // waiting on the tunnel) finds no proxy to swap, so the copy is compared once more as it lands.
    readonly started: Promise<unknown>;
    // Whether a turn is running anywhere on this daemon, as the supervisor's own `busy` reads it.
    readonly busy: () => boolean;
    // Hears every move of the engine store's pointers (an Update, a revert, a channel switch, the daily check); answers the stop.
    readonly enginesMoved: (heard: () => void) => () => void;
    // Hears every run that settles; answers the stop.
    readonly runSettled: (heard: () => void) => () => void;
    readonly logger: Pick<Logger, "warn">;
}

/**
 * Carries the proxy over to the selected copy the moment the engine store's pointer moves, or, where a turn was running
 * then, once a run settles and none is: what a 30-second comparison of the store against the running copy did until
 * 2026-12-07. Answers the stop.
 */
export const swapOnEngineMoves = (supervisor: Pick<TranslatorSupervisor, "swapIfStale">, triggers: SwapTriggers): (() => void) => {
    // Set while a move may not have reached the proxy yet; a settle asks again only then, so an idle daemon reads nothing.
    let owed = false;
    const carryOver = (): void => {
        owed = true;
        void supervisor
            .swapIfStale()
            .then((swapped) => {
                if (swapped || !triggers.busy()) {
                    owed = false;
                }
            })
            .catch((error: Error) => triggers.logger.warn({ err: error }, "translator: version swap check failed"));
    };
    let stopped = false;
    void triggers.started.then(() => {
        if (!stopped) {
            carryOver();
        }
    });
    const stops = [
        triggers.enginesMoved(carryOver),
        triggers.runSettled(() => {
            if (owed) {
                carryOver();
            }
        }),
    ];
    return () => {
        stopped = true;
        for (const stop of stops) {
            stop();
        }
    };
};
