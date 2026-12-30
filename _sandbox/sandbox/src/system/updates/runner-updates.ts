import { unlessAborted } from "@intentic/base/async";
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
   machine moves a runner built from a checkout onto the published release (ic recreate.blood update_leaves_checkout).

   A CHECKOUT-BUILT SANDBOX KEEPS ITS PUBLISHED RUNNERS CURRENT (2026-12-02). Its own version names no release, so the
   first rule above would leave a stable runner under it on the release it was set up with for good. The owner runs
   this sandbox from a checkout and its runners on stable, so such a runner is asked to update to the newest of its
   channel under the same guards.

   "NOTHING NEWER YET" IS NO FAILED TRY, AND A RUNNER THAT MOVED STARTS OVER (2026-12-27). Both climbed the ladder of the
   refusals. omen's runner took 1.480.0 at 13:03, a success only a parent with a release of its own counted as one; asked
   again at 15:12, minutes before 1.481.0 was cut, it had nothing to take, and was due next at 18:12. 1.481.0 is the
   first release whose runner uses its parent's Codex and Gemini sign-ins (runners/sign-ins/reach.ts), and omen kept
   refusing them long after it was out. So a channel with nothing newer is asked again an hour later, however often it
   said so, and a runner whose version moved owes nothing for the tries before.

   A TURN THAT NEEDS A NEWER BUILD ASKS FOR IT ITSELF (2026-12-28). intentic-runner was set up on 1.485.0 at 12:40 and ran
   turns nearly without a break: no two looks ten minutes apart ever found it idle, and the one gap long enough was cut
   by this sandbox restarting at 20:00, which also forgot the first look. That restart brought a build that sends no wake,
   message or Continue to a runner without `turn-policy`. 1.487.0 had it and was downloaded on the runner's machine, and
   still every such turn there died asking a person to press Update (breeze-4vhr three times, cider-cmth three times). So
   the turn asks for the update itself where nothing else runs there, and waits for it (updateForTurn), and the looks
   come twice as often. */

// How often the runners are looked at, the housekeeping clock's own tick. The second idle look is what lets an update
// go, so a runner is updated within about two of these after its last turn ends.
const RUNNER_UPDATE_EVERY_MS = 5 * 60_000;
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

// How often a turn waiting on an update a person asked for looks whether it is over.
const DRAIN_LOOK_MS = 5_000;
// How soon after an ask a turn may have it asked again: sooner than the ladder's hour, since a turn is waiting on it.
const TURN_RETRY_MS = 10 * 60_000;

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
    // When it was last asked to update, by a look or for a turn.
    askedAt?: number | undefined;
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
    // Whether a turn of this sandbox runs on this runner now, the conversations whose turn only waits for its update aside.
    readonly busy: (runnerId: string, waiting: ReadonlySet<string>) => boolean;
    // Whether the runner itself holds a live turn, asked of it right before an update: one this sandbox has not taken up
    // again since it restarted reads as idle here. Absent, this sandbox's own word stands.
    readonly holdsTurn?: (runnerId: string) => Promise<boolean>;
    // The relayed update, streamed as the machine prints it.
    readonly update: (host: string, slug: string) => AsyncIterable<DeviceFlowLine>;
    // Keeps new work off the runner until the returned release runs (runners/fleet/runner-drain.ts); absent, nothing is kept off.
    readonly drain?: (runnerId: string) => () => void;
    // Whether it is kept from new work now, by an update this module did not ask for (a person's button) too.
    readonly draining?: (runnerId: string) => boolean;
    // Taken before the update is asked: waits, up to the bound, for the runner to dial back on a socket other than the
    // one it holds now, true once it has. Absent, the drain ends with the update's own answer.
    readonly watchRestart?: (runnerId: string) => (timeoutMs: number) => Promise<boolean>;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now: () => number;
    // Waits out the time between two looks of a waiting turn, or until its stop; the clock's own unless a test says.
    readonly pause?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

export interface RunnerUpdateState {
    readonly watches: Map<string, RunnerUpdateWatch>;
    // The update under way of each runner, which whoever else wants one waits for instead of asking again.
    readonly underWay: Map<string, Promise<UpdateAnswer>>;
    // The conversations whose turn waits for each runner's update.
    readonly waiting: Map<string, Set<string>>;
}

export const newRunnerUpdateState = (): RunnerUpdateState => ({ watches: new Map(), underWay: new Map(), waiting: new Map() });

// How one update of a runner ended: its container was replaced and it dialled back (`back`) or has not yet (`away`), its
// channel had nothing newer, or it never ran (`error`, in the machine's words).
type UpdateAnswer = { readonly kind: "back" | "away" | "nothing-newer" } | { readonly kind: "failed"; readonly error: string };

// A runner no look has seen yet.
const UNWATCHED: RunnerUpdateWatch = { idleAtLastLook: false, tries: 0, retryAt: 0 };

// Nothing owed for the asks before: what a runner starts over with.
const OWES_NOTHING = { tries: 0, retryAt: 0, askedAt: undefined } as const;

// What is remembered of a runner as it stands now: one whose version moved since owes nothing for the asks before.
const rememberedOf = (state: RunnerUpdateState, runner: RunnerUpdateView): RunnerUpdateWatch => {
    const last = state.watches.get(runner.id) ?? UNWATCHED;
    const moved = last.version !== undefined && runner.version !== undefined && last.version !== runner.version;
    return { ...last, ...(moved ? OWES_NOTHING : {}), version: runner.version ?? last.version };
};

const NOBODY: ReadonlySet<string> = new Set();
const busyWith = (state: RunnerUpdateState, deps: Pick<RunnerUpdateDeps, "busy">, runnerId: string): boolean => deps.busy(runnerId, state.waiting.get(runnerId) ?? NOBODY);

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

// The update asked, the runner kept from new work until it is over, and how it ended.
const updateDrained = async (runner: RunnerUpdateView, deps: RunnerUpdateDeps): Promise<UpdateAnswer> => {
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
        if (end.error !== undefined) {
            return { kind: "failed", error: end.error };
        }
        return { kind: nothingNewer(end) ? "nothing-newer" : returned === false ? "away" : "back" };
    } catch (error) {
        deps.logger.warn({ ...about, err: errorMessage(error) }, "runners: the runner's update did not run; tried again later");
        await settle(undefined);
        return { kind: "failed", error: errorMessage(error) };
    }
};

// One update of one runner, asked for by a look or by a turn: its tries counted, and shared with whoever wants one meanwhile.
const askUpdate = (state: RunnerUpdateState, deps: RunnerUpdateDeps, runner: RunnerUpdateView, before: RunnerUpdateWatch): Promise<UpdateAnswer> => {
    const now = deps.now();
    // Spent before the update runs, so one that hangs or throws still waits out the ladder.
    const tries = before.tries + 1;
    const asked: RunnerUpdateWatch = { ...before, idleAtLastLook: false, askedAt: now };
    state.watches.set(runner.id, { ...asked, tries, retryAt: now + runnerUpdateRetryMs(tries) });
    // A checkout build names no release: its runners are asked for the newest of their channel instead.
    const to = deps.own === DEV_VERSION ? "the newest of its channel" : deps.own;
    deps.logger.info({ runner: runner.id, host: runner.host, from: runner.version, to }, "runners: updating a runner, kept from new work until it is back");
    const answer = updateDrained(runner, deps).then((ended) => {
        if (ended.kind === "nothing-newer") {
            state.watches.set(runner.id, { ...asked, retryAt: now + RELEASE_LOOK_MS });
        }
        return ended;
    });
    state.underWay.set(runner.id, answer);
    void answer.finally(() => state.underWay.delete(runner.id));
    return answer;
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
        if (state.underWay.has(runner.id)) {
            // A turn has it under way.
            continue;
        }
        const now = deps.now();
        const busy = busyWith(state, deps, runner.id);
        const before = rememberedOf(state, runner);
        const hostConnected = runner.host !== undefined && deps.hostConnected(runner.host);
        const verdict = judgeRunnerUpdate(deps.own, runner, hostConnected, busy, before, now);
        if (verdict.kind === "leave") {
            // Level again (by this, by a person's button, or by a newer release of its own): the ladder starts over.
            const level = verdict.why === "current" || verdict.why === "dev-build";
            state.watches.set(runner.id, { ...before, idleAtLastLook: !busy, ...(level ? OWES_NOTHING : {}) });
            continue;
        }
        if ((await deps.holdsTurn?.(runner.id)) === true) {
            state.watches.set(runner.id, { ...before, idleAtLastLook: false });
            continue;
        }
        await askUpdate(state, deps, runner, before);
    }
};

/** What a turn that needs a newer build of its runner than it runs got: an update that went ahead, or why there was none. */
export type RunnerUpdatedForTurn = { readonly updated: true } | { readonly updated: false; readonly why: string };

const notUpdated = (why: string): RunnerUpdatedForTurn => ({ updated: false, why });

// Why a runner a turn needs updated is left as it is, as the turn ends on it.
const LEFT_BECAUSE: Partial<Record<Extract<RunnerUpdateVerdict, { kind: "leave" }>["why"], string>> = {
    offline: "It went offline before it could be updated.",
    "no-host": "This sandbox does not know which computer it runs on, so it could not update it.",
    "host-offline": "The computer it runs on is not connected to this sandbox, so it could not be updated from here.",
    busy: "Other turns are running there, and updating it now would cut them off.",
    "backing-off": "It was asked to update a few minutes ago and still runs that build.",
};

const answered = (answer: UpdateAnswer): RunnerUpdatedForTurn => {
    switch (answer.kind) {
        case "back":
            return { updated: true };
        case "away":
            return notUpdated("It was updated and is not back yet.");
        case "nothing-newer":
            return notUpdated("Its release channel has no newer build yet.");
        case "failed":
            return notUpdated(`It could not be updated: ${answer.error.replace(/[.\s]+$/u, "")}.`);
    }
};

const clockPause = async (ms: number, signal: AbortSignal | undefined): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await unlessAborted(new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))), signal, undefined);
    clearTimeout(timer);
};

/** A turn that needs a newer build of its runner. */
export interface UpdatingTurn {
    readonly runnerId: string;
    readonly conversationId: string;
    readonly signal: AbortSignal | undefined;
}

// What a turn does at one look: ends with what it got, looks again in a while, or follows an update to its end.
type TurnLook = { readonly ended: RunnerUpdatedForTurn } | "again" | { readonly following: Promise<UpdateAnswer> };

// Why a runner no update is under way on is left as it is for a turn that needs a newer build; undefined when it is asked.
const leftForTurn = async (state: RunnerUpdateState, deps: RunnerUpdateDeps, runner: RunnerUpdateView): Promise<string | undefined> => {
    const { askedAt } = rememberedOf(state, runner);
    const hostConnected = runner.host !== undefined && deps.hostConnected(runner.host);
    const busy = busyWith(state, deps, runner.id) || (await deps.holdsTurn?.(runner.id)) === true;
    // Refused by this sandbox whatever the builds, idle or not at the last look, and due sooner than a look's own.
    const asTurn: RunnerUpdateWatch = { idleAtLastLook: true, tries: 0, retryAt: askedAt === undefined ? 0 : askedAt + TURN_RETRY_MS };
    const verdict = judgeRunnerUpdate(deps.own, { ...runner, refused: true }, hostConnected, busy, asTurn, deps.now());
    return verdict.kind === "leave" ? (LEFT_BECAUSE[verdict.why] ?? "It could not be updated from here.") : undefined;
};

/**
 * Why a turn sent to this runner now would not have it updated (updateForTurn), for work placed there before it has a
 * turn; undefined where it would, an update already under way included.
 */
export const updateHeldUp = async (state: RunnerUpdateState, deps: RunnerUpdateDeps, runnerId: string): Promise<string | undefined> => {
    const runner = (await deps.runners()).find(({ id }) => id === runnerId);
    const coming = state.underWay.has(runnerId) || deps.draining?.(runnerId) === true;
    return runner === undefined || coming ? undefined : leftForTurn(state, deps, runner);
};

// One look of a turn at its runner, `found` being the version it ran as the turn began to wait.
const lookForTurn = async (state: RunnerUpdateState, deps: RunnerUpdateDeps, runner: RunnerUpdateView, found: string | undefined): Promise<TurnLook> => {
    if (runner.version !== found) {
        // A person's update brought it up while this one waited.
        return { ended: { updated: true } };
    }
    const underWay = state.underWay.get(runner.id);
    if (underWay !== undefined) {
        return { following: underWay };
    }
    if (deps.draining?.(runner.id) === true) {
        return "again";
    }
    const why = await leftForTurn(state, deps, runner);
    if (why !== undefined) {
        return { ended: notUpdated(why) };
    }
    // Another turn may have asked while the runner was.
    return { following: state.underWay.get(runner.id) ?? askUpdate(state, deps, runner, rememberedOf(state, runner)) };
};

/**
 * Brings a runner up to date for a turn whose needs its build does not meet, saying `updating` once it waits on an
 * update, one already under way included. A runner other turns run on is left alone: the conversation goes on in this
 * sandbox instead (loops/leave-outdated-runner.ts). Undefined once the turn was stopped; the update goes on without it.
 */
export async function* updateForTurn(
    state: RunnerUpdateState,
    deps: RunnerUpdateDeps,
    { runnerId, conversationId, signal }: UpdatingTurn,
): AsyncGenerator<"updating", RunnerUpdatedForTurn | undefined> {
    const waiting = state.waiting.get(runnerId) ?? new Set<string>();
    state.waiting.set(runnerId, waiting.add(conversationId));
    const viewed = async (): Promise<RunnerUpdateView | undefined> => (await deps.runners()).find(({ id }) => id === runnerId);
    try {
        let runner = await viewed();
        const found = runner?.version;
        while (runner !== undefined) {
            const look = await lookForTurn(state, deps, runner, found);
            if (look !== "again" && "ended" in look) {
                return look.ended;
            }
            yield "updating";
            if (look !== "again") {
                const ended = await unlessAborted(look.following, signal, undefined);
                return ended === undefined ? undefined : answered(ended);
            }
            await (deps.pause ?? clockPause)(DRAIN_LOOK_MS, signal);
            if (signal?.aborted === true) {
                return undefined;
            }
            runner = await viewed();
        }
        return notUpdated("It is no longer one of this sandbox's runners.");
    } finally {
        waiting.delete(conversationId);
    }
}

// The look on the daemon's housekeeping clock (chore-clock.ts), with its memory of the last look kept for the daemon's life.
export const runnerUpdatesChore = (deps: RunnerUpdateDeps, state: RunnerUpdateState = newRunnerUpdateState()): Chore => ({
    name: "runners-follow-release",
    everyMs: RUNNER_UPDATE_EVERY_MS,
    run: () => runRunnerUpdates(state, deps),
});
