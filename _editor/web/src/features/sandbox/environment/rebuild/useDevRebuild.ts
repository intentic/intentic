import { type DeviceCommandResult, readDevRebuildLog } from "@intentic/sandbox-contract/schemas/devices";
import { computed, type ComputedRef, effectScope, type EffectScope, reactive, type ShallowRef, shallowRef, watch } from "vue";
import { compileFraction, rebuildFraction, readRebuildProgress, stageStart } from "./devRebuildStages";
import {
    type DevRebuildPhase,
    type DevRebuildRun,
    fill,
    idleRun,
    liveOnMachine,
    noteWait,
    reach,
    rebuildRunning,
    restartCanLand,
    STAGE_ORDER,
    type SwapPolicy,
} from "./devRebuildRun";
import { cancelRebuild, setSwapPolicy } from "./devRebuildLevers";
import { gateLetThrough, pressed, pressStands, releaseGate, unpress } from "./devRebuildPress";
import { keptRebuild, runKey } from "./keptRebuild";
import { keepRebuild, pastRebuild } from "./rebuildHistory";
import { forgetRetirement, retireLater } from "./rebuildRetirement";
import { runDeviceCommand } from "../../../../models/sandbox/devices/useDevices";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { RESTART_PATIENCE_MS } from "../../../../models/sandbox/live/sandboxRestart";
import { followReturn, type ReturnAt, type ReturnFollow } from "../../../../workbench/operations/followReturn";
import { hubWorkKey } from "../../../../workbench/operations/hubSection";
import { onScreen } from "../../../../workbench/window/onScreen";
import { type HeldOperation, holdOperation } from "../../../../workbench/operations/operations";
import { t } from "@intentic/ui/i18n";
import { useNow } from "@intentic/ui/async";

// FOLLOWING A REBUILD THAT NOTHING ON THIS PAGE OWNS. `dev-rebuild` starts a detached build on the machine holding the
// checkout and returns at once; the build then outlives the button, the card, the daemon and the container, because the
// last thing it does is swap this sandbox onto the image it just built. So the run cannot be a component's ref: it is
// kept per slug at module scope, held in the operations ledger, and re-read from the machine's own log — which is the
// only place its progress exists at all. Leaving the tab, reloading, and the restart itself all resume the same run.
// Its follower (followReturn.ts) reads that log rather than what the sandbox answers with: the log tells of the build
// and of the swap alike, and its exit mark is the landing.

export type { DevRebuildPhase, DevRebuildRun };
export { rebuildRunning };

// HOW LONG THE RESTART STEP MAY GO UNHEARD-FROM BEFORE THE CARD STOPS PROMISING A RECONNECT. The patience the lane and
// the gate already give a restart this browser asked for (sandboxRestart.ts), so the card does not keep saying
// "reconnects on its own" after every other surface has stopped saying it. A healthy swap is back in about half a
// minute — the confirmation promises ~30s, and a poll every four seconds hears it at once — so two minutes of nothing
// is well past one. It is not a verdict: `ic` itself gives a slow first boot up to eight minutes (health.rs,
// ANSWER_BUDGET), so what ends here is the promise and not the follow. The polls go on, and the first read that lands
// puts the card straight back; only the patience (PATIENCE) stops them.
export const OUT_OF_CONTACT_MS = RESTART_PATIENCE_MS;

/**
 * Whether this run lost contact in its restart step: in the swap, which takes down the daemon every read rides, with
 * no read landing for OUT_OF_CONTACT_MS. On 2026-10-06 the new daemon crash-looped and the card said "Restarting onto
 * it" for eighteen minutes while the machine's log already held the answer. A run the silence ceiling then ended still
 * counts, so `lost` can say it was this rather than a log that went quiet.
 */
export const outOfContact = (run: DevRebuildRun, now: number): boolean => {
    if (run.stage !== `swap` || run.heardAt === undefined) {
        return false;
    }
    return rebuildRunning(run.phase) ? now - run.heardAt >= OUT_OF_CONTACT_MS : run.phase === `lost` && run.unheard;
};

/** Seconds a settled run took; undefined for one adopted mid-flight, whose start nothing here ever saw. */
export const rebuildSeconds = (run: DevRebuildRun): number | undefined =>
    run.startedAt === undefined ? undefined : Math.max(0, Math.round(((run.endedAt ?? Date.now()) - run.startedAt) / 1000));

// Slow enough not to tax a laptop over its own tunnel, fast enough that the pane moves while you watch it.
const POLL_MS = 4_000;
// The pace at a held gate out of sight: its log says nothing new until the gate opens, nobody is reading the card, and
// each read runs a command on the owner's computer. (2026-12-22) One rebuild left at its gate for an evening was read
// 5,800 times, more than half of them by windows in the tray. Short against the restart that ends the wait (about half a
// minute), which is still read as it happens; a window coming back reads at once.
const UNSEEN_GATE_POLL_MS = 20_000;
// A clock of its own, so elapsed time keeps counting between polls.
const TICK_MS = 1_000;
// The ceiling on silence, in both of the ways a rebuild can go silent: a log nobody has written to for this long with
// no exit mark is not a slow build any more, and a machine this browser has not heard from for this long is not a
// rebuild it is still following.
const ABANDON_MS = 15 * 60_000;
// No ceiling on the build itself: a log still growing after two hours is a slow build, not a lost one, and this repo's
// own rebuild has taken that long on a laptop. What ends a follow is the exit mark, or one of the two silences above,
// the second of which is this patience, whichever phase it falls in. Fifteen minutes where a swap gets three: a build
// leaves its own machine too busy to answer, and `ic` gives a slow first boot up to eight.
const PATIENCE = { working: ABANDON_MS, away: ABANDON_MS, back: ABANDON_MS, everyMs: POLL_MS };
// A log that isn't there yet is a redirect that hasn't landed; past this it is a log that never will.
const GRACE_MS = 20_000;
const PROBE_AGAIN_MS = 30_000;

const runs = new Map<string, DevRebuildRun>();
const probedAt = new Map<string, number>();

// WHAT IS LEFT ON SCREEN OF A BUILD THE READER WALKED AWAY FROM, held for as long as this browser is following one.
// A run of the operations ledger rather than the card's own for the same reason this one is: the reader leaves the
// section precisely because the build doesn't need them. The hub row carries it while they are still in the hub; the
// restart it ends in carries it everywhere else, and through the swap that ends it, which is the part that reaches them
// wherever they are, as a workspace that stops answering.
const ENVIRONMENT_ROW = hubWorkKey(`sandbox`, `environment`);
// A function, so the label is said in the language active when the build is marked.
const what = (): string => t(`sandbox.useDevRebuild.rebuildingFromCheckout`);
// The card's own `restarting` line, said to a reader who is no longer on the card, and only once the restart can land.
const quiet = () => ({
    title: t(`sandbox.useDevRebuild.restartingOntoImageBuilt`),
    detail: t(`common.restartQuiet.detail`),
});

/** How a followed rebuild ended, as `settle` puts it on the card. */
interface Ending {
    readonly phase: DevRebuildPhase;
    readonly trouble?: string | undefined;
    readonly unheard?: boolean;
}

interface Followed {
    readonly held: HeldOperation;
    readonly scope: EffectScope;
    /** Where the silence stands, once the machine has gone out of contact. */
    readonly at: ShallowRef<ReturnAt | undefined>;
    /** Undefined until the machine has taken the build. */
    follow?: ReturnFollow<Ending> | undefined;
}
const followed = new Map<string, Followed>();

// Files the run in the ledger, unless it is there already.
const mark = (slug: string): Followed => {
    const known = followed.get(slug);
    if (known !== undefined) {
        return known;
    }
    const run = runFor(slug);
    const at = shallowRef<ReturnAt>();
    const kept = (): object | undefined => {
        const { startedAt, heardAt, stage, stageAt, swapAssumed: assumed } = run;
        // A build found running has no start to go on from: a reload finds it running again, or not at all.
        return startedAt === undefined ? undefined : { startedAt, restart: stage === `swap` ? { heardAt, stageAt, assumed, at: at.value } : undefined };
    };
    // Held at the gate, the sandbox's tile stops its spinner and says it waits on the owner instead, on every page; let
    // through from here, the restart is said from the press.
    const says = () => ({
        what: pressed(slug) ? quiet().title : what(),
        endsInRestart: {
            quiet: quiet(),
            fromPress: pressed(slug),
            waits: run.waiting ? t(`sandbox.sandboxRestart.imageBuiltWaiting`) : undefined,
            notYet: !restartCanLand(run),
            follow: kept(),
        },
    });
    const held = holdOperation(runKey(slug), says(), { hub: ENVIRONMENT_ROW });
    const scope = effectScope(true);
    scope.run(() => watch(says, (now) => held.facts(now)));
    const made: Followed = { held, scope, at };
    followed.set(slug, made);
    return made;
};

const runFor = (slug: string): DevRebuildRun => {
    const existing = runs.get(slug);
    if (existing !== undefined) {
        return existing;
    }
    const fresh = reactive(idleRun());
    runs.set(slug, fresh);
    return fresh;
};

// Lets go of the follow, and of any countdown to clearing the last ending: a new one of either replaces both.
const letGo = (slug: string): void => {
    forgetRetirement(slug);
    const mine = followed.get(slug);
    mine?.follow?.stop();
    if (mine !== undefined) {
        mine.follow = undefined;
        mine.at.value = undefined;
    }
};

// One read's worth of stage movement, applied only where it is forward.
const noteProgress = (run: DevRebuildRun, lines: readonly string[]): void => {
    const progress = readRebuildProgress(lines);
    if (progress === undefined || !reach(run, progress.stage)) {
        return;
    }
    run.detail = progress.detail ?? run.detail;
    run.layers = progress.layers ?? run.layers;
    fill(run, rebuildFraction(progress));
};

// Turbo's own count fills the compile's share: the one stage with nothing else to count, which only pulsed before.
// The total is turbo's once its summary says it, and until then the last run's, which is the same graph give or take.
const noteTasks = (run: DevRebuildRun, slug: string): void => {
    const total = run.tasks?.total ?? pastRebuild(slug)?.tasks;
    if (run.stage === `compile` && run.tasks !== undefined && total !== undefined) {
        fill(run, compileFraction(run.tasks.started, total));
    }
};

// A terminal phase ends the follow and its run: what stays on screen from here is an outcome, not a wait.
const settle = (run: DevRebuildRun, slug: string, { phase, trouble, unheard = false }: Ending): void => {
    run.phase = phase;
    run.endedAt = Date.now();
    run.trouble = trouble;
    run.unheard = unheard;
    run.releasedAt = undefined;
    noteWait(run, false);
    if (phase === "done") {
        reach(run, "swap");
        fill(run, 1);
        // The next card's measure: this one's steps, each as long as it took here.
        keepRebuild(slug, { ...run, tasks: run.tasks?.total ?? run.tasks?.started });
    }
    letGo(slug);
    unpress(slug);
    followed.get(slug)?.scope.stop();
    followed.get(slug)?.held.end();
    followed.delete(slug);
    if (phase === `done` || phase === `cancelled`) {
        retireLater(run, slug);
    }
};

// A DAEMON GOING QUIET IS NOT ALWAYS THE SWAP. On rog, 2026-10-15, the machine's network dropped in the middle of the
// image build: the sandbox's tunnel went with it, `ic` restarted the sandbox to get it back, and every read failed for
// minutes. The card took that for the swap, then called the build's failure (the image's first download, in the same
// outage) a failure of "Restarting onto it", and drew the image step finished. The swap narrates under `intentic: `
// before it takes the daemon down (dev-sandbox.sh, recreate.sh, ic), so the first log that lands settles it: the swap
// is confirmed where that log shows it, and otherwise the run goes back to the step the log is on, never behind the
// furthest one it had already shown.
const settleAssumption = (run: DevRebuildRun, lines: readonly string[]): void => {
    if (!run.swapAssumed) {
        return;
    }
    run.swapAssumed = false;
    const progress = readRebuildProgress(lines);
    if (progress?.stage === `swap`) {
        return;
    }
    const shown = run.stageAt.image === undefined ? `compile` : `image`;
    const stage = progress !== undefined && STAGE_ORDER.indexOf(progress.stage) > STAGE_ORDER.indexOf(shown) ? progress.stage : shown;
    const { swap: _assumed, ...stageAt } = run.stageAt;
    const onIt = progress?.stage === stage ? progress : undefined;
    Object.assign(run, {
        stage,
        stageAt,
        detail: onIt?.detail,
        layers: onIt?.layers,
        fraction: onIt === undefined ? stageStart(stage) : rebuildFraction(onIt),
    });
};

// What one read of the machine's log means for a run believed to be in flight, and how it ended if it did. The exit mark
// is the only thing that ends a rebuild; everything else is a build still going, however quiet.
const absorb = (run: DevRebuildRun, slug: string, text: string): Ending | undefined => {
    const log = readDevRebuildLog(text);
    // A gate holding prints nothing for as long as it holds, so its silence is the owner's and not a stalled build's.
    run.quietFor = log.waiting ? 0 : log.quietFor;
    run.hold = log.hold ?? run.hold;
    run.tasks = log.tasks ?? run.tasks;
    run.swapping ||= log.swapping;
    if (!log.missing) {
        run.lines = log.lines;
        settleAssumption(run, log.lines);
    }
    if (log.exitCode !== undefined) {
        run.exitCode = log.exitCode;
        return { phase: log.cancelled ? "cancelled" : log.exitCode === 0 ? "done" : "failed" };
    }
    const vanished = log.missing && Date.now() - (run.startedAt ?? 0) > GRACE_MS;
    // A process the machine says is alive is still a build, however long it has been quiet: it is what blocks the next
    // one, so the card keeps it, with its cancel, rather than calling it lost.
    if (vanished || (log.alive !== true && !log.waiting && (log.quietFor ?? 0) * 1_000 > ABANDON_MS)) {
        return { phase: "lost" };
    }
    noteProgress(run, log.lines);
    noteTasks(run, slug);
    // The gate's word is the swap's own start, where the narration under it may still be ic's last build lines.
    if (log.swapping && reach(run, `swap`)) {
        fill(run, stageStart(`swap`));
    }
    // Asked on every read, holding or not: the gate's own word is what ends a press's standing.
    const stands = pressStands(run, slug, log.waiting);
    noteWait(run, log.waiting && !stands);
    run.phase = "building";
    run.trouble = undefined;
    return undefined;
};

// A daemon that does not know this command will not learn it by being asked again: the page is newer than the container
// serving it, which is a dogfooding state and not a fact about the build. Anything else it answers — the device asleep,
// the tunnel sulking — is worth another try in four seconds.
const DRIFTED: ReadonlySet<number> = new Set([400, 404]);

// A read that never arrived. The daemon going quiet once the restart can land is MOST OFTEN the swap onto the new image —
// it is this container being replaced — whereas an answer that says the device is away leaves the build itself unjudged,
// and so does a silence before then: that is this page's connection, and the build is where it was.
const unread = (run: DevRebuildRun, contact: ShallowRef<boolean>, error: unknown): Ending | undefined => {
    if (error instanceof SandboxHttpError) {
        if (DRIFTED.has(error.status)) {
            return { phase: "lost", trouble: error.message };
        }
        run.trouble = error.message;
        return undefined;
    }
    if (!restartCanLand(run)) {
        run.trouble = t(`sandbox.useSandboxLiveness.sandboxStoppedResponding`);
        return undefined;
    }
    contact.value = false;
    run.phase = "restarting";
    run.trouble = undefined;
    // Taken as the swap, so it dates the last stage even when the log never got to say so, and marked as taken, for a
    // log that lands and says otherwise (`settleAssumption`).
    if (run.stage !== `swap`) {
        run.swapAssumed = true;
    }
    reach(run, "swap");
    fill(run, stageStart("swap"));
    return undefined;
};

/** Reads the machine's log until it says how the build ended, from the restart step's silence where a reload was in it. */
const follow = (slug: string, hostId: string, from?: ReturnAt): void => {
    const run = runFor(slug);
    letGo(slug);
    const mine = mark(slug);
    // Contact with the machine, as the reads have it: the page's own connection drops for reasons that are not the build's.
    const contact = shallowRef(from?.phase !== `away`);
    let askedAt = 0;
    const read = async (): Promise<Ending | undefined> => {
        if (run.waiting && !onScreen.value && Date.now() - askedAt < UNSEEN_GATE_POLL_MS) {
            return undefined;
        }
        askedAt = Date.now();
        let result: DeviceCommandResult;
        try {
            result = await runDeviceCommand(hostId, `dev-rebuild-log`);
        } catch (error) {
            return mine.follow === following ? unread(run, contact, error) : undefined;
        }
        // A follow begun or ended while this was out has the card now; this answer is about before it.
        if (mine.follow !== following) {
            return undefined;
        }
        if (result.ok) {
            // `message`, never `output`: the latter is the raw `run_command` answer, exit line and stream fences and all.
            run.heardAt = Date.now();
            const ending = absorb(run, slug, result.message);
            if (ending === undefined) {
                contact.value = true;
                following.heard();
            }
            return ending;
        }
        // The device turned the read away — a switch of its own, a path out of its reach. The build is still out there and
        // this browser has lost its only window on it, which is exactly what `lost` says.
        if (result.refused) {
            return { phase: "lost", trouble: result.message };
        }
        // A READ THAT DIDN'T LAND IS NOT A BUILD THAT FAILED. The device took the command and killed it at its deadline,
        // which on a machine loaded by the very build being read about is a thing that happens: the build is detached out
        // there regardless. Say so on the card and ask again in four seconds.
        run.trouble = result.message;
        return undefined;
    };
    const following = followReturn<Ending>({
        reachable: () => contact.value,
        landed: read,
        moved: (at) => {
            mine.at.value = at.phase === `away` ? at : undefined;
        },
        // Nothing heard from the machine at all for this long is no longer a build being followed, whatever the last read said.
        gaveUp: () => ({ phase: "lost", trouble: run.trouble, unheard: true }),
        patience: PATIENCE,
        from,
        // The log is on the machine, whichever way it is reached, and is read out of sight too: its silence counts from
        // the last read.
        asksAway: true,
        unseen: true,
    });
    mine.follow = following;
    void following.ended.then((ending) => settle(run, slug, ending));
    following.ask();
};

// Back in sight, every followed rebuild is read now rather than at whatever is left of its wait.
watch(onScreen, (seen) => {
    for (const { follow: following } of seen ? followed.values() : []) {
        following?.ask();
    }
});

// One read, no follow: only a log that grew in the last couple of minutes is a rebuild worth putting on screen
// unasked. An unreachable device says nothing here — this browser asked unprompted, and there is no run for it to
// be about.
const probe = async (slug: string, hostId: string): Promise<void> => {
    const run = runFor(slug);
    let result: DeviceCommandResult;
    try {
        result = await runDeviceCommand(hostId, `dev-rebuild-log`);
    } catch {
        // Nothing to report, and nobody asked; only the read is forgiven, not what is made of its answer.
        return;
    }
    // A run begun while this read was out (the reader pressed rebuild) owns the card now; this answer is about before it.
    if (!result.ok || run.phase !== `idle`) {
        return;
    }
    const log = readDevRebuildLog(result.message);
    if (!liveOnMachine(log)) {
        return;
    }
    adoptRead(run, slug, hostId, log);
};

// Puts a rebuild found running out there on the card and follows it from there.
const adoptRead = (run: DevRebuildRun, slug: string, hostId: string, log: ReturnType<typeof readDevRebuildLog>): void => {
    // No `startedAt`: the log's age says when this build last printed, not when it began, and the card would rather
    // show no clock than one counting from the wrong moment.
    Object.assign(run, idleRun(), {
        phase: "building",
        lines: log.lines,
        quietFor: log.waiting ? 0 : log.quietFor,
        heardAt: Date.now(),
        hold: log.hold,
        swapping: log.swapping,
    });
    noteProgress(run, log.lines);
    noteWait(run, log.waiting);
    follow(slug, hostId);
};

export interface DevRebuildFollower {
    run: DevRebuildRun;
    /** Seconds this run has been going, ticking while it is live; undefined before one starts. */
    elapsed: ComputedRef<number | undefined>;
    /**
     * Fires the rebuild and follows it, then lays `policy` (when the restart lands) once it is under way, as the levers'
     * own run (devRebuildLevers.ts), whatever became of the card that asked. Resolves once it is under way, not once it
     * is built.
     */
    start: (hostId: string, policy?: SwapPolicy) => Promise<void>;
    /** Picks up a rebuild already running out there: one this tab never started, or one it started before a reload. */
    adopt: (hostId: string) => void;
    /** Clears a settled run off the card now (a quiet ending also clears itself: rebuildRetirement.ts); never a live one. */
    dismiss: () => void;
    /** Sets when the restart lands (devRebuildLevers.ts `setSwapPolicy`). Answers the refusal's sentence, if any. */
    setPolicy: (hostId: string, next: SwapPolicy) => Promise<string | undefined>;
    /**
     * Lets the restart through, as "Restart now" does wherever it is offered: `setPolicy(hostId, "built")`, drawn from
     * the press when the gate is holding (the restart under way, claimed at once) and put back if the machine refuses.
     */
    release: (hostId: string) => Promise<string | undefined>;
    /** Draws the held gate as let through by the sandbox itself (`devSwapWhenIdle` released), as a press of it is. */
    letThrough: () => void;
    /** Stops the build, before the swap only. Answers the machine's sentence when it refused (the swap had begun). */
    cancel: (hostId: string) => Promise<string | undefined>;
}

// One read after a start was turned away: adopts the rebuild still running there, if there is one. A read that fails
// says nothing either way, and the start's own refusal stands.
const adoptRunning = async (run: DevRebuildRun, slug: string, hostId: string): Promise<boolean> => {
    let result: DeviceCommandResult;
    try {
        result = await runDeviceCommand(hostId, `dev-rebuild-log`);
    } catch {
        // allow(silent-catch): the start's refusal is what the card shows when this read cannot add to it
        return false;
    }
    if (!result.ok) {
        return false;
    }
    const log = readDevRebuildLog(result.message);
    if (!liveOnMachine(log)) {
        return false;
    }
    // The clock belongs to the start that was turned away, not to the build found running.
    adoptRead(run, slug, hostId, log);
    return true;
};

export function useDevRebuild(slug: string): DevRebuildFollower {
    const run = runFor(slug);

    // The RUN is module state because the build outlives this component; the CLOCK that draws it is not, because a
    // second only needs counting while somebody is reading it. Idle cards write nothing and re-render nothing.
    const now = useNow(() => rebuildRunning(run.phase), TICK_MS);

    const fire = async (hostId: string): Promise<void> => {
        letGo(slug);
        unpress(slug);
        // A build this browser started has a first stage it watched begin, which is the one thing an adopted run lacks.
        Object.assign(run, idleRun(), { phase: "starting", startedAt: Date.now(), heardAt: Date.now(), stageAt: { compile: Date.now() } });
        mark(slug);
        try {
            const result = await runDeviceCommand(hostId, `dev-rebuild`);
            if (!result.ok) {
                // Turned away because a rebuild is already going there (the guard's exit, not the device's own refusal):
                // that one is the answer, so the card shows it, with its cancel and restart levers, rather than a
                // failure with nothing to act on.
                if (result.refused || !(await adoptRunning(run, slug, hostId))) {
                    settle(run, slug, { phase: "failed", trouble: result.message });
                }
                return;
            }
            run.phase = "building";
            follow(slug, hostId);
        } catch (error) {
            settle(run, slug, { phase: "failed", trouble: error instanceof Error ? error.message : t(`sandbox.useDevRebuild.couldntReachDevice`) });
        }
    };
    // The hold is laid after the start, which clears whatever an earlier run left: the build is minutes from its gate.
    const start = async (hostId: string, policy: SwapPolicy = `built`): Promise<void> => {
        await fire(hostId);
        if (policy !== `built` && rebuildRunning(run.phase)) {
            void setSwapPolicy(slug, run, hostId, policy);
        }
    };

    // Two ways a run exists that this component never started: one a page before this one followed, and a log still
    // growing because someone ran the rebuild in a terminal. One read of the machine settles both.
    const adopt = (hostId: string): void => {
        if (rebuildRunning(run.phase)) {
            return;
        }
        const kept = keptRebuild(slug);
        if (kept !== undefined) {
            const { startedAt, restart } = kept;
            // A reload in the restart step resumes that step on the clock it already had: the same silence, still
            // counting, rather than a fresh one.
            Object.assign(run, idleRun(), {
                phase: "building",
                startedAt,
                heardAt: restart?.heardAt ?? Date.now(),
                stageAt: restart?.stageAt ?? { compile: startedAt },
                swapAssumed: restart?.assumed ?? false,
            });
            if (restart !== undefined) {
                reach(run, "swap");
                fill(run, stageStart("swap"));
            }
            follow(slug, hostId, restart?.at);
            return;
        }
        const last = probedAt.get(slug);
        if (run.phase !== `idle` || (last !== undefined && Date.now() - last < PROBE_AGAIN_MS)) {
            return;
        }
        probedAt.set(slug, Date.now());
        void probe(slug, hostId);
    };

    const elapsed = computed(() => {
        const from = run.startedAt;
        return from === undefined ? undefined : Math.max(0, Math.round(((run.endedAt ?? now.value) - from) / 1000));
    });

    return {
        run,
        elapsed,
        start,
        adopt,
        setPolicy: (hostId, next) => setSwapPolicy(slug, run, hostId, next),
        release: (hostId) => releaseGate(slug, run, hostId),
        letThrough: () => gateLetThrough(slug, run),
        cancel: (hostId) => cancelRebuild(slug, run, hostId, () => followed.get(slug)?.follow?.ask()),
        dismiss: () => {
            if (!rebuildRunning(run.phase)) {
                forgetRetirement(slug);
                Object.assign(run, idleRun());
            }
        },
    };
}
