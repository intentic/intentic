import { errorMessage } from "@intentic/base/errors";
import { plural } from "@intentic/base/format";
import type { Log } from "@intentic/local-agent";
import type { IcRun } from "../tools/ic-run.js";
import { holdIcFlow, icInFlight } from "../tools/sandboxes.js";

// THE SHAPE OF EVERY BACKGROUND `ic` ROUND this agent runs over its sandboxes (auto-prepare.ts, auto-backup.ts,
// probation-watch.ts): one slug at a time, never one a person's flow is touching, and a slug that keeps failing sits out
// a doubling number of rounds instead of failing loudly every time. The decisions live here, pure over their inputs,
// so each round is tested without timers or an `ic`.

// Backoff ceiling in rounds: a permanently failing slug is still retried, just rarely.
const MAX_SKIP_TICKS = 8;

// How many rounds a slug sits out after its n-th consecutive failure: 1, 2, 4, up to MAX_SKIP_TICKS.
export const ticksToSkip = (failures: number): number => (failures <= 0 ? 0 : Math.min(2 ** (failures - 1), MAX_SKIP_TICKS));

// Consecutive failures and remaining sit-out rounds, per slug; a slug that succeeds or leaves the fleet takes its
// entries with it.
export interface RoundState {
    readonly failures: Map<string, number>;
    readonly waits: Map<string, number>;
}

export const newRoundState = (): RoundState => ({ failures: new Map(), waits: new Map() });

export type { IcRun } from "../tools/ic-run.js";

// One job of a round: what it is called in the log, the `ic` run for one slug, and what a run that exited 0 says (a
// success may say nothing, which is the watch's usual answer).
export interface SlugJob {
    readonly name: string;
    readonly run: (slug: string) => Promise<IcRun>;
    readonly said: (slug: string, run: IcRun) => string | undefined;
    // Left out of what is in flight: a run other rounds need not wait for, as ic makes it give way to theirs.
    readonly givesWay?: boolean;
}

// ic's last output line names the outcome or, on failure, what broke.
export const lastLine = (output: string): string | undefined => output.split(/\r?\n/).findLast((line) => line.trim() !== "");

// Says `line` unless what it is about (`key`) was last said the same: `what` is what counts as the same, for a line that
// carries a figure which moves every time.
export const sayOnce = (said: Map<string, string>, key: string, line: string, log: Log, what = line): void => {
    if (said.get(key) !== what) {
        said.set(key, what);
        log(line);
    }
};

const runOne = async (state: RoundState, slug: string, job: SlugJob, log: Log): Promise<void> => {
    const release = job.givesWay === true ? () => undefined : holdIcFlow(slug, { moves: false });
    let run: IcRun;
    try {
        run = await job.run(slug);
    } catch (error) {
        // runIc throws when this machine has no ic at all; backoff keeps that from repeating every round.
        run = { code: 1, output: errorMessage(error) };
    } finally {
        release();
    }
    if (run.code === 0) {
        state.failures.delete(slug);
        state.waits.delete(slug);
        const said = job.said(slug, run);
        if (said !== undefined) {
            log(said);
        }
        return;
    }
    const failures = (state.failures.get(slug) ?? 0) + 1;
    state.failures.set(slug, failures);
    state.waits.set(slug, ticksToSkip(failures));
    log(
        `${job.name} ${slug}: failed (attempt ${failures}, retrying after ${plural(ticksToSkip(failures), "tick")}) — ${lastLine(run.output) ?? "no output"}`,
    );
};

// Serialised: two ic runs at once double the machine's worst moment for no benefit. `busy` is the slugs a flow of this
// process is touching right now, left alone until the next round.
export const runRound = async (state: RoundState, targets: readonly string[], job: SlugJob, log: Log, busy: Pick<ReadonlySet<string>, "has"> = icInFlight): Promise<void> => {
    // Drops entries for slugs no longer here, so history can't leak onto a reused name.
    for (const slug of [...state.failures.keys(), ...state.waits.keys()]) {
        if (!targets.includes(slug)) {
            state.failures.delete(slug);
            state.waits.delete(slug);
        }
    }
    for (const slug of targets) {
        if (busy.has(slug)) {
            continue;
        }
        const wait = state.waits.get(slug) ?? 0;
        if (wait > 0) {
            state.waits.set(slug, wait - 1);
            continue;
        }
        // one ic run at a time is the point (see above)
        await runOne(state, slug, job, log);
    }
};

export interface Rounds {
    readonly stop: () => void;
    // Whether a round is under way right now: the keeper reads the probation watch's, so the two never run ic at once.
    readonly running: () => boolean;
}

// A round the caller can bring forward: an event that makes the next round worth running now (a sandbox falling asleep,
// for the wake round) runs it at once rather than at its pace.
export interface NudgedRounds extends Rounds {
    // A round now when none is under way; one right after it when one is.
    readonly nudge: () => void;
}

// A round after `first` ms, then one after each `next()` ms, never two at once: the next is scheduled only once the
// last has finished. A round that throws (docker missing or wedged, a config that does not read) costs that round
// alone, said under `name`: this agent just needs to still be there when the machine is back.
export const startRounds = (name: string, log: Log, first: number, next: () => number, round: () => Promise<void>): NudgedRounds => {
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    let busy = false;
    let nudged = false;
    const schedule = (delay: number): void => {
        clearTimeout(timer);
        // allow(product-polling): each round's own pace is its caller's (a daily backup, the engine disk's reading where
        // the OS pushes no free-space change, the keeper's lease); this only spaces them, one after the other.
        timer = setTimeout(() => void tick(), delay);
    };
    const tick = async (): Promise<void> => {
        busy = true;
        try {
            await round();
        } catch (error) {
            log(`${name}: skipped this round — ${errorMessage(error)}`);
        } finally {
            busy = false;
        }
        if (!stopped) {
            const asked = nudged;
            nudged = false;
            schedule(asked ? 0 : next());
        }
    };
    schedule(first);
    return {
        stop: (): void => {
            stopped = true;
            clearTimeout(timer);
        },
        running: () => busy,
        nudge: (): void => {
            if (stopped) {
                return;
            }
            if (busy) {
                nudged = true;
                return;
            }
            schedule(0);
        },
    };
};
