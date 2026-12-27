import { errorMessage } from "@intentic/base/errors";
import type { RunnerSummary } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { runnerSlug } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { DeviceFlowLine } from "@intentic/sandbox-contract/schemas/devices";
import { DEV_VERSION, isNewer } from "@intentic/sandbox-contract/state/versions";
import type { Logger } from "pino";
import type { Chore } from "../chore-clock.js";

/* RUNNERS FOLLOW THIS SANDBOX'S RELEASE (2026-11-10). A runner is built from the stable image of the day it was set up,
   and nothing moved it after that: the machine's background download leaves runners out ("a runner's image is the
   parent's decision to reconcile", machine auto-prepare.ts), and no parent ever reconciled. The editor's Update button
   shows only for an "outdated" badge, and two pulls of `:stable` a release apart read as the same build when neither side
   read a digest. So runner-omen-runner, set up on 2026-11-09 from 1.406.0, never got 1.407.0's "a runner is never
   quiet" and was slept by its machine the next morning, while its parent ran the release that had the fix.

   So this sandbox brings its runners up to its own release itself, through the same relayed update the button sends
   (`ic sandbox update runner-<name>` on the machine that asked for the runner). A runner is updated only when:
   - this sandbox and the runner both run a published release, the runner's older (a checkout build names no release);
   - it is online, and the machine that set it up is connected here (only that machine can reach its Docker);
   - no turn of this sandbox has run on it at this look or at the one before, since the update restarts its container.
   An update the machine refused, or that left the runner where it was, is tried again later, each time later still, so a
   runner that cannot move costs a request a day, not one per look.

   A RUNNER THIS SANDBOX WOULD REFUSE IS UPDATED WHATEVER THE BUILDS (2026-12-02). The first rule leaves a checkout build
   alone, on either side, since neither names a release to compare. But a runner whose hello lacks a guarantee this
   sandbox needs (RUNNER_CAPABILITIES) gets no turn at all, and nothing else moves it: omen's runner, built from a
   checkout on 11-21 under this dev parent, refused every turn from 11-24 on, each one telling the owner to press an
   Update button its machine refused too. Such a runner is updated under the same idle, online and back-off guards; its
   machine moves a runner built from a checkout onto the published release (ic recreate.rs update_leaves_checkout).

   A CHECKOUT-BUILT SANDBOX KEEPS ITS PUBLISHED RUNNERS CURRENT (2026-12-02). Its own version names no release, so the
   first rule above would leave a stable runner under it on the release it was set up with for good. The owner runs
   this sandbox from a checkout and its runners on stable, so such a runner is asked to update to the newest of its
   channel under the same guards.

   "NOTHING NEWER YET" IS NO FAILED TRY, AND A RUNNER THAT MOVED STARTS OVER (2026-12-27). Both climbed the ladder of the
   refusals. omen's runner took 1.480.0 at 13:03, a success only a parent with a release of its own counted as one; asked
   again at 15:12, minutes before 1.481.0 was cut, it had nothing to take, and was due next at 18:12. 1.481.0 is the
   first release whose runner uses its parent's Codex and Gemini sign-ins (runners/sign-ins/reach.ts), and omen kept
   refusing them long after it was out. So a channel with nothing newer is asked again an hour later, however often it
   said so, and a runner whose version moved owes nothing for the tries before. */

// How often the runners are looked at. The second idle look is what lets an update go, so a runner is updated within
// about two of these after its last turn ends.
const RUNNER_UPDATE_EVERY_MS = 10 * 60_000;
// How long a runner whose update went ahead is kept from new work for it to dial back on a new socket: the machine has
// recreated its container by the time the update ends, and a runner's daemon boots and dials in well within this.
export const RUNNER_BACK_MS = 5 * 60_000;
// What the machine's update answers when the channel has nothing newer: its container was left as it was. The machine
// says it in its own words (_devices/machine sandboxes.ts swapResult); ic's own line is the one an older machine passed on.
const NOTHING_NEWER = /nothing was restarted|no newer sandbox image/iu;
// After its channel had nothing newer: about how long a release takes to reach an idle runner.
const RELEASE_LOOK_MS = 60 * 60_000;
// After an update that left the runner behind: an hour, then longer, up to a day.
const RETRY_MS = [60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000] as const;

export const runnerUpdateRetryMs = (tries: number): number => (tries <= 0 ? 0 : RETRY_MS[Math.min(tries, RETRY_MS.length) - 1] ?? 0);

// The runner as this decision reads it: its summary's identity, where it lives and what it runs.
// `refused` is its hello lacking a guarantee this sandbox needs (missingRunnerCapabilities), so no turn is sent there.
export type RunnerUpdateView = Pick<RunnerSummary, "id" | "host" | "online" | "version"> & { readonly refused?: boolean };

// What is remembered of one runner between looks.
export interface RunnerUpdateWatch {
    // Whether the last look found nothing of this sandbox running on it.
    idleAtLastLook: boolean;
    // Updates asked for that have not brought it level, and the earliest the next may be.
    tries: number;
    retryAt: number;
    // The version it ran at the last look, where it said one.
    version?: string | undefined;
}

type RunnerUpdateVerdict =
    | { readonly kind: "update" }
    | { readonly kind: "leave"; readonly why: "dev-build" | "current" | "offline" | "no-host" | "host-offline" | "busy" | "settling" | "backing-off" };

// One look at one runner. Pure over this sandbox's version, the runner, whether its machine is connected here, whether a
// turn runs on it, what the last look left, and the clock.
export const judgeRunnerUpdate = (
    own: string,
    runner: RunnerUpdateView,
    hostConnected: boolean,
    busy: boolean,
    watch: RunnerUpdateWatch,
    now: number,
): RunnerUpdateVerdict => {
    if (runner.refused !== true) {
        if (runner.version === undefined || runner.version === DEV_VERSION) {
            return { kind: "leave", why: "dev-build" };
        }
        // A checkout build names no release to bring the runner up to, so it keeps a published runner on the newest of
        // its own channel instead: the machine's update says when there is nothing newer, and the back-off spaces that.
        if (own !== DEV_VERSION && !isNewer(own, runner.version)) {
            return { kind: "leave", why: "current" };
        }
    }
    if (!runner.online) {
        return { kind: "leave", why: "offline" };
    }
    if (runner.host === undefined) {
        return { kind: "leave", why: "no-host" };
    }
    if (!hostConnected) {
        return { kind: "leave", why: "host-offline" };
    }
    if (busy) {
        return { kind: "leave", why: "busy" };
    }
    if (!watch.idleAtLastLook) {
        return { kind: "leave", why: "settling" };
    }
    if (now < watch.retryAt) {
        return { kind: "leave", why: "backing-off" };
    }
    return { kind: "update" };
};

export interface RunnerUpdateDeps {
    // This daemon's own release.
    readonly own: string;
    readonly runners: () => Promise<readonly RunnerUpdateView[]>;
    // Whether the machine with this host id is connected to this sandbox now.
    readonly hostConnected: (host: string) => boolean;
    // Whether a turn of this sandbox runs on this runner now.
    readonly busy: (runnerId: string) => boolean;
    // The relayed update, streamed as the machine prints it.
    readonly update: (host: string, slug: string) => AsyncIterable<DeviceFlowLine>;
    // Keeps new work off the runner until the returned release runs (runners/fleet/runner-drain.ts); absent, nothing is kept off.
    readonly drain?: (runnerId: string) => () => void;
    // Taken before the update is asked: waits, up to the bound, for the runner to dial back on a socket other than the
    // one it holds now, true once it has. Absent, the drain ends with the update's own answer.
    readonly watchRestart?: (runnerId: string) => (timeoutMs: number) => Promise<boolean>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
}

interface RunnerUpdateState {
    readonly watches: Map<string, RunnerUpdateWatch>;
}

export const newRunnerUpdateState = (): RunnerUpdateState => ({ watches: new Map() });

// The machine's own last word on the relayed update: its error, or its result, or neither (a stream that ends with no
// terminal frame is the runner restarting under it, which is the update going ahead).
interface UpdateEnd {
    readonly error?: string;
    readonly result?: string;
}
const endAfter = (end: UpdateEnd, line: DeviceFlowLine): UpdateEnd =>
    line.kind === "error" ? { error: line.message } : line.kind === "result" ? { result: line.message } : end;

const nothingNewer = (end: UpdateEnd): boolean => end.result !== undefined && NOTHING_NEWER.test(end.result);

export type RunnerHold = Pick<RunnerUpdateDeps, "drain" | "watchRestart">;

/**
 * Keeps a runner from new work around one update of it, from before the ask. The answer takes how the update ended (or
 * undefined: it never ran) and lets work back once the runner is on a new socket, saying whether it came back in time;
 * at once, saying nothing, where nothing was restarted.
 */
const holdForUpdate = (runnerId: string, { drain, watchRestart }: RunnerHold): ((end: UpdateEnd | undefined) => Promise<boolean | undefined>) => {
    const release = drain?.(runnerId) ?? (() => undefined);
    const back = watchRestart?.(runnerId);
    return async (end) => {
        try {
            const restarted = end !== undefined && end.error === undefined && !nothingNewer(end);
            return restarted ? await back?.(RUNNER_BACK_MS) : undefined;
        } finally {
            release();
        }
    };
};

/** A person's update of a runner (the Devices card's button, the composer's), relayed line by line and held as the chore's is. */
export async function* heldRunnerUpdate(runnerId: string, lines: AsyncIterable<DeviceFlowLine>, hold: RunnerHold): AsyncGenerator<DeviceFlowLine> {
    const settle = holdForUpdate(runnerId, hold);
    let end: UpdateEnd | undefined = {};
    try {
        for await (const line of lines) {
            end = endAfter(end, line);
            yield line;
        }
    } catch (error) {
        end = undefined;
        throw error;
    } finally {
        // The reader has the machine's last word now; the runner takes another few minutes to be back.
        void settle(end);
    }
}

// The update asked, the runner kept from new work until it is over. Whether its channel had nothing newer.
const updateDrained = async (runner: RunnerUpdateView, deps: RunnerUpdateDeps): Promise<boolean> => {
    const settle = holdForUpdate(runner.id, deps);
    const about = { runner: runner.id, host: runner.host };
    try {
        let end: UpdateEnd = {};
        for await (const line of deps.update(runner.host ?? "", runnerSlug(runner.id))) {
            end = endAfter(end, line);
        }
        if (end.error !== undefined) {
            deps.logger.warn({ ...about, error: end.error }, "runners: the machine refused the runner's update; tried again later");
        }
        const returned = await settle(end);
        if (returned !== undefined) {
            deps.logger.info({ ...about, returned }, returned ? "runners: the runner is back from its update" : "runners: the runner was not back from its update in time; work may go to it again");
        }
        return nothingNewer(end);
    } catch (error) {
        deps.logger.warn({ ...about, err: errorMessage(error) }, "runners: the runner's update did not run; tried again later");
        await settle(undefined);
        return false;
    }
};

// One look at every runner: each one behind this sandbox's release, idle for two looks, is updated, one at a time.
export const runRunnerUpdates = async (state: RunnerUpdateState, deps: RunnerUpdateDeps): Promise<void> => {
    const runners = await deps.runners();
    const enrolled = new Set(runners.map((runner) => runner.id));
    for (const id of state.watches.keys()) {
        if (!enrolled.has(id)) {
            state.watches.delete(id);
        }
    }
    for (const runner of runners) {
        const now = deps.now();
        const busy = deps.busy(runner.id);
        const last = state.watches.get(runner.id) ?? { idleAtLastLook: false, tries: 0, retryAt: 0 };
        const moved = last.version !== undefined && runner.version !== undefined && last.version !== runner.version;
        const before: RunnerUpdateWatch = { ...last, ...(moved ? { tries: 0, retryAt: 0 } : {}), version: runner.version ?? last.version };
        const hostConnected = runner.host !== undefined && deps.hostConnected(runner.host);
        const verdict = judgeRunnerUpdate(deps.own, runner, hostConnected, busy, before, now);
        if (verdict.kind === "leave") {
            // Level again (by this, by a person's button, or by a newer release of its own): the ladder starts over.
            const level = verdict.why === "current" || verdict.why === "dev-build";
            state.watches.set(runner.id, { ...before, idleAtLastLook: !busy, ...(level ? { tries: 0, retryAt: 0 } : {}) });
            continue;
        }
        // Spent before the update runs, so one that hangs or throws still waits out the ladder.
        const tries = before.tries + 1;
        state.watches.set(runner.id, { ...before, idleAtLastLook: false, tries, retryAt: now + runnerUpdateRetryMs(tries) });
        // A checkout build names no release: its runners are asked for the newest of their channel instead.
        const to = deps.own === DEV_VERSION ? "the newest of its channel" : deps.own;
        deps.logger.info({ runner: runner.id, host: runner.host, from: runner.version, to }, "runners: updating a runner, kept from new work until it is back");
        if (await updateDrained(runner, deps)) {
            state.watches.set(runner.id, { ...before, idleAtLastLook: false, retryAt: now + RELEASE_LOOK_MS });
        }
    }
};

// The look on the daemon's housekeeping clock (chore-clock.ts), with its memory of the last look kept for the daemon's life.
export const runnerUpdatesChore = (deps: RunnerUpdateDeps): Chore => {
    const state = newRunnerUpdateState();
    return { name: "runners-follow-release", everyMs: RUNNER_UPDATE_EVERY_MS, run: () => runRunnerUpdates(state, deps) };
};
