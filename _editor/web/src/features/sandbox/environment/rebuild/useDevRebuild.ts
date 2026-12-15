import { parseJsonWith } from "@intentic/base/json";
import { type DeviceCommandResult, readDevRebuildLog } from "@intentic/sandbox-contract/schemas/devices";
import { computed, type ComputedRef, reactive } from "vue";
import { z } from "zod";
import { compileFraction, type DevRebuildStage, rebuildFraction, readRebuildProgress, stageStart } from "./devRebuildStages";
import { type DevRebuildPhase, type DevRebuildRun, idleRun, liveOnMachine, rebuildRunning } from "./devRebuildRun";
import { keepRebuild, pastRebuild } from "./rebuildHistory";
import { forgetRetirement, retireLater } from "./rebuildRetirement";
import { runDeviceCommand } from "../../../../models/sandbox/devices/useDevices";
import { SandboxHttpError } from "../../../../client/sandbox/sandboxHttpError";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { expectRestart, RESTART_PATIENCE_MS, type RestartQuiet } from "../../../../models/sandbox/live/sandboxRestart";
import { removeStoredValue, storedValue, storeValue } from "../../../../app/storage/browserStorage";
import { beginHubWork, hubWorkKey } from "../../../../workbench/hub/hubWork";
import { t } from "@intentic/ui/i18n";
import { useNow } from "@intentic/ui/async";

// FOLLOWING A REBUILD THAT NOTHING ON THIS PAGE OWNS. `dev-rebuild` starts a detached build on the machine holding the
// checkout and returns at once; the build then outlives the button, the card, the daemon and the container, because the
// last thing it does is swap this sandbox onto the image it just built. So the run cannot be a component's ref: it is
// kept per slug at module scope, marked in localStorage, and re-read from the machine's own log — which is the only
// place its progress exists at all. Leaving the tab, reloading, and the restart itself all resume the same run.

export type { DevRebuildPhase, DevRebuildRun };
export { rebuildRunning };

// HOW LONG THE RESTART STEP MAY GO UNHEARD-FROM BEFORE THE CARD STOPS PROMISING A RECONNECT. The patience the lane and
// the gate already give a restart this browser asked for (sandboxRestart.ts), so the card does not keep saying
// "reconnects on its own" after every other surface has stopped saying it. A healthy swap is back in about half a
// minute — the confirmation promises ~30s, and a poll every four seconds hears it at once — so two minutes of nothing
// is well past one. It is not a verdict: `ic` itself gives a slow first boot up to eight minutes (health.rs,
// ANSWER_BUDGET), so what ends here is the promise and not the follow. The polls go on, and the first read that lands
// puts the card straight back; only ABANDON_S stops them.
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
// A clock of its own, so elapsed time keeps counting between polls.
const TICK_MS = 1_000;
// The ceiling on silence, in both of the ways a rebuild can go silent: a log nobody has written to for this long with
// no exit mark is not a slow build any more, and a machine this browser has not heard from for this long is not a
// rebuild it is still following.
const ABANDON_S = 15 * 60;
// A log that isn't there yet is a redirect that hasn't landed; past this it is a log that never will.
const GRACE_MS = 20_000;
// Past this, a marker left by a tab closed mid-build describes a rebuild nobody is waiting for.
const MARKER_GOOD_FOR_MS = 60 * 60_000;
const PROBE_AGAIN_MS = 30_000;

const markerKey = (slug: string): string => `intentic.devRebuild.${slug}`;

// THE RESTART STEP'S SILENCE, KEPT ACROSS A RELOAD. Anywhere else a reload re-dates contact from the moment this browser
// starts asking again, since a tab closed mid-build says nothing about the build. The restart is the exception: there
// the silence IS the sandbox, the daemon these reads ride being the thing replaced, so a reload twenty minutes into a
// swap that never came back must not paint a fresh "Restarting onto it" and hand it another fifteen. A key beside the
// marker rather than a new shape for it, so a page from either side of the swap still reads the marker as a number.
const restartKey = (slug: string): string => `${markerKey(slug)}.restart`;

interface RestartRecord {
    readonly heardAt: number;
    readonly stageAt: Partial<Record<DevRebuildStage, number>>;
    /** Only assumed (DevRebuildRun.swapAssumed), so the first log a reloaded page reads can still undo it. */
    readonly assumed: boolean;
}

// What a stored record must hold to be read at all: storage outlives every version of this page, so it is parsed
// rather than trusted. `image` is absent for a swap the log reached without docker ever printing in its tail.
const RestartRecordSchema = z.object({
    heardAt: z.number(),
    stageAt: z.object({ image: z.number().optional(), swap: z.number() }),
    assumed: z.boolean().optional(),
});

const keepRestart = (run: DevRebuildRun, slug: string): void => {
    if (run.stage !== `swap` || run.heardAt === undefined || !rebuildRunning(run.phase)) {
        return;
    }
    const record: RestartRecord = { heardAt: run.heardAt, stageAt: run.stageAt, assumed: run.swapAssumed };
    storeValue(restartKey(slug), JSON.stringify(record));
};

// A record older than the run it sits beside belongs to a rebuild before it, and is no record of this one.
const restartOf = (slug: string, startedAt: number): RestartRecord | undefined => {
    const text = storedValue(restartKey(slug));
    if (text === undefined) {
        return undefined;
    }
    // A half-written or hand-edited record is no record at all; the reload dates contact afresh.
    const record = parseJsonWith(text, RestartRecordSchema);
    if (record === undefined || record.heardAt < startedAt || record.stageAt.swap < startedAt) {
        return undefined;
    }
    const { image, swap } = record.stageAt;
    // An image step dated before the run began is the same stale record's, and draws no number rather than a wrong one.
    const stageAt = image !== undefined && image >= startedAt ? { compile: startedAt, image, swap } : { compile: startedAt, swap };
    return { heardAt: record.heardAt, stageAt, assumed: record.assumed ?? false };
};

const runs = new Map<string, DevRebuildRun>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
// Which follow owns a slug's polls. `stop` can clear a pending timer but not a read already awaiting its answer; the
// generation is how that read learns it was superseded, rather than scheduling a second chain beside the new one.
const generations = new Map<string, number>();
const probedAt = new Map<string, number>();

// WHAT IS LEFT ON SCREEN OF A BUILD THE READER WALKED AWAY FROM, held for as long as this browser is following one.
// Both are kept here rather than by the card for the same reason the run is: the reader leaves the section precisely
// because the build doesn't need them. The hub row carries it while they are still in the hub; the restart
// expectation carries it everywhere else, and through the swap that ends it — which is the part that reaches them
// wherever they are, as a workspace that stops answering.
const ENVIRONMENT_ROW = hubWorkKey(`sandbox`, `environment`);
// A function, so the label is said in the language active when the build is marked.
const what = (): string => t(`sandbox.useDevRebuild.rebuildingFromCheckout`);
// The card's own `restarting` line, said to a reader who is no longer on the card. Hedged on WHEN, not on what: a
// poll four seconds stale can't tell the swap from a machine the build has buried, and both are this rebuild's doing.
const quiet = (): RestartQuiet => ({
    title: t(`sandbox.useDevRebuild.restartingOntoImageBuilt`),
    detail: t(`common.restartQuiet.detail`),
});
const marks = new Map<string, () => void>();

const mark = (slug: string): void => {
    if (marks.has(slug)) {
        return;
    }
    // No sandbox selected means nothing is reading the ledger either: the hub row still marks, and the expectation
    // would have no surface to appear on.
    const sandbox = useSandbox().activeSandboxId.value;
    const ends = [
        beginHubWork(ENVIRONMENT_ROW, what()),
        ...(sandbox === undefined ? [] : [expectRestart({ sandbox, id: `dev-rebuild`, what: what(), quiet: quiet() })]),
    ];
    marks.set(slug, () => {
        for (const end of ends) {
            end();
        }
    });
};

const unmark = (slug: string): void => {
    marks.get(slug)?.();
    marks.delete(slug);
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

// Ends the follow, and any countdown to clearing the last ending: a new follow or a new ending replaces both.
const stop = (slug: string): void => {
    forgetRetirement(slug);
    generations.set(slug, (generations.get(slug) ?? 0) + 1);
    const timer = timers.get(slug);
    if (timer !== undefined) {
        clearTimeout(timer);
        timers.delete(slug);
    }
};

const STAGE_ORDER: readonly DevRebuildStage[] = ["compile", "image", "swap"];

// WHERE THE STAGE IS KEPT MONOTONIC, and the reason it is kept on the run rather than computed by the card: the read is
// a bounded tail, so evidence of a stage scrolls away while that stage is still running.
const reach = (run: DevRebuildRun, stage: DevRebuildStage): boolean => {
    if (STAGE_ORDER.indexOf(stage) < STAGE_ORDER.indexOf(run.stage)) {
        return false;
    }
    if (stage !== run.stage) {
        run.stage = stage;
        run.detail = undefined;
        run.layers = undefined;
    }
    run.stageAt[stage] ??= Date.now();
    return true;
};

// The bar only ever fills: a tail whose newest layer line belongs to an earlier docker stage would otherwise rewind it.
const fill = (run: DevRebuildRun, to: number): void => {
    run.fraction = Math.max(run.fraction, to);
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

// THE GATE'S HOLD, timed. It is the owner's wait rather than the build's, so it is kept apart: the image step's clock
// would otherwise grow by however long somebody left the restart held, and teach the next run that the image takes it.
const noteWait = (run: DevRebuildRun, waiting: boolean): void => {
    const now = Date.now();
    if (waiting && run.waitingSince === undefined) {
        run.waitingSince = now;
    }
    if (!waiting && run.waitingSince !== undefined) {
        run.waits = [...run.waits, { from: run.waitingSince, to: now }];
        run.waitingSince = undefined;
    }
    run.waiting = waiting;
};

// Turbo's own count fills the compile's share: the one stage with nothing else to count, which only pulsed before.
// The total is turbo's once its summary says it, and until then the last run's, which is the same graph give or take.
const noteTasks = (run: DevRebuildRun, slug: string): void => {
    const total = run.tasks?.total ?? pastRebuild(slug)?.tasks;
    if (run.stage === `compile` && run.tasks !== undefined && total !== undefined) {
        fill(run, compileFraction(run.tasks.started, total));
    }
};

// A terminal phase ends the follow and drops the marker: what stays on screen from here is an outcome, not a wait.
const settle = (run: DevRebuildRun, slug: string, phase: DevRebuildPhase, trouble?: string): void => {
    run.phase = phase;
    run.endedAt = Date.now();
    run.trouble = trouble;
    noteWait(run, false);
    if (phase === "done") {
        reach(run, "swap");
        fill(run, 1);
        // The next card's measure: this one's steps, each as long as it took here.
        keepRebuild(slug, { ...run, tasks: run.tasks?.total ?? run.tasks?.started });
    }
    removeStoredValue(markerKey(slug));
    removeStoredValue(restartKey(slug));
    stop(slug);
    unmark(slug);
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
const settleAssumption = (run: DevRebuildRun, slug: string, lines: readonly string[]): void => {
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
    removeStoredValue(restartKey(slug));
};

// What one read of the machine's log means for a run believed to be in flight. The exit mark is the only thing that
// ends a rebuild; everything else is a build still going, however quiet.
const absorb = (run: DevRebuildRun, slug: string, text: string): void => {
    const log = readDevRebuildLog(text);
    // A gate holding prints nothing for as long as it holds, so its silence is the owner's and not a stalled build's.
    run.quietFor = log.waiting ? 0 : log.quietFor;
    run.hold = log.hold ?? run.hold;
    run.tasks = log.tasks ?? run.tasks;
    run.swapping ||= log.swapping;
    if (!log.missing) {
        run.lines = log.lines;
        settleAssumption(run, slug, log.lines);
    }
    if (log.exitCode !== undefined) {
        run.exitCode = log.exitCode;
        settle(run, slug, log.cancelled ? "cancelled" : log.exitCode === 0 ? "done" : "failed");
        return;
    }
    const vanished = log.missing && Date.now() - (run.startedAt ?? 0) > GRACE_MS;
    // A process the machine says is alive is still a build, however long it has been quiet: it is what blocks the next
    // one, so the card keeps it, with its cancel, rather than calling it lost.
    if (vanished || (log.alive !== true && !log.waiting && (log.quietFor ?? 0) > ABANDON_S)) {
        settle(run, slug, "lost");
        return;
    }
    noteProgress(run, log.lines);
    noteTasks(run, slug);
    // The gate's word is the swap's own start, where the narration under it may still be ic's last build lines.
    if (log.swapping && reach(run, `swap`)) {
        fill(run, stageStart(`swap`));
    }
    noteWait(run, log.waiting);
    run.phase = "building";
    run.trouble = undefined;
};

// A daemon that does not know this command will not learn it by being asked again: the page is newer than the container
// serving it, which is a dogfooding state and not a fact about the build. Anything else it answers — the device asleep,
// the tunnel sulking — is worth another try in four seconds.
const DRIFTED: ReadonlySet<number> = new Set([400, 404]);

// A read that never arrived. The daemon going quiet mid-build is MOST OFTEN the swap onto the new image — it is this
// container being replaced — whereas an answer that says the device is away leaves the build itself unjudged.
const unread = (run: DevRebuildRun, slug: string, error: unknown): void => {
    if (error instanceof SandboxHttpError) {
        if (DRIFTED.has(error.status)) {
            settle(run, slug, "lost", error.message);
            return;
        }
        run.trouble = error.message;
        return;
    }
    run.phase = "restarting";
    run.trouble = undefined;
    // Taken as the swap, so it dates the last stage even when the log never got to say so, and marked as taken, for a
    // log that lands and says otherwise (`settleAssumption`).
    if (run.stage !== `swap`) {
        run.swapAssumed = true;
    }
    reach(run, "swap");
    fill(run, stageStart("swap"));
};

const poll = async (slug: string, hostId: string): Promise<void> => {
    const run = runFor(slug);
    const generation = generations.get(slug);
    const superseded = (): boolean => generations.get(slug) !== generation;
    try {
        const result = await runDeviceCommand(hostId, `dev-rebuild-log`);
        if (superseded()) {
            return;
        }
        if (result.ok) {
            // `message`, never `output`: the latter is the raw `run_command` answer, exit line and stream fences and all.
            run.heardAt = Date.now();
            absorb(run, slug, result.message);
        } else if (result.refused) {
            // The device turned the read away — a switch of its own, a path out of its reach. The build is still out
            // there and this browser has lost its only window on it, which is exactly what `lost` says.
            settle(run, slug, "lost", result.message);
        } else {
            // A READ THAT DIDN'T LAND IS NOT A BUILD THAT FAILED. The device took the command and killed it at its
            // deadline, which on a machine loaded by the very build being read about is a thing that happens: the
            // build is detached out there regardless. Say so on the card and ask again in four seconds.
            run.trouble = result.message;
        }
    } catch (error) {
        if (superseded()) {
            return;
        }
        unread(run, slug, error);
    }
    if (!rebuildRunning(run.phase)) {
        return;
    }
    // Nothing heard from the machine at all for this long — reads killed at their deadline, a device reported away, a
    // daemon that never came back from the swap — is no longer a build being followed, whatever the last read said.
    if (Date.now() - (run.heardAt ?? Date.now()) > ABANDON_S * 1_000) {
        run.unheard = true;
        settle(run, slug, "lost", run.trouble);
        return;
    }
    keepRestart(run, slug);
    // No wall-clock ceiling on the follow: a log still growing after two hours is a slow build, not a lost one, and
    // this repo's own rebuild has taken that long on a laptop. What ends a follow is the exit mark arriving, or one of
    // the two silences above — never how long a reader has been waiting.
    timers.set(
        slug,
        // allow(product-polling): a rebuild running on the owner's device, whose log is read only when asked; it goes on out of sight, since its silence deadline (ABANDON_S) counts from the last read
        setTimeout(() => void poll(slug, hostId), POLL_MS),
    );
};

const follow = (slug: string, hostId: string): void => {
    stop(slug);
    void poll(slug, hostId);
};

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
    Object.assign(run, idleRun(), { phase: "building", lines: log.lines, quietFor: log.waiting ? 0 : log.quietFor, heardAt: Date.now() });
    noteProgress(run, log.lines);
    noteWait(run, log.waiting);
    mark(slug);
    follow(slug, hostId);
};

export interface DevRebuildFollower {
    run: DevRebuildRun;
    /** Seconds this run has been going, ticking while it is live; undefined before one starts. */
    elapsed: ComputedRef<number | undefined>;
    /** Fires the rebuild and follows it. Resolves once it is under way, not once it is built. */
    start: (hostId: string) => Promise<void>;
    /** Picks up a rebuild already running out there: one this tab never started, or one it started before a reload. */
    adopt: (hostId: string) => void;
    /** Clears a settled run off the card now (a quiet ending also clears itself: rebuildRetirement.ts); never a live one. */
    dismiss: () => void;
    /** Holds the restart at the swap gate until `release`. Answers the machine's sentence when it refused. */
    hold: (hostId: string) => Promise<string | undefined>;
    /** Lets the restart through: at once when the gate is holding, at the gate when the build gets there otherwise. */
    release: (hostId: string) => Promise<string | undefined>;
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
    // The marker and the clock belong to the start that was turned away, not to the build found running.
    removeStoredValue(markerKey(slug));
    adoptRead(run, slug, hostId, log);
    return true;
};

// One of the rebuild's levers on the machine: undefined when it took, otherwise the sentence to show beside the lever.
const pull = async (hostId: string, command: `dev-rebuild-hold` | `dev-rebuild-release` | `dev-rebuild-cancel`): Promise<string | undefined> => {
    try {
        const result = await runDeviceCommand(hostId, command);
        return result.ok ? undefined : result.message;
    } catch (error) {
        return error instanceof Error ? error.message : t(`sandbox.useDevRebuild.couldntReachDevice`);
    }
};

// Drawn at once, and put back if the machine says no: the log's next read says the same thing a few seconds later.
const setHold = async (run: DevRebuildRun, hostId: string, held: boolean): Promise<string | undefined> => {
    const before = run.hold;
    run.hold = held;
    const refused = await pull(hostId, held ? `dev-rebuild-hold` : `dev-rebuild-release`);
    if (refused !== undefined) {
        run.hold = before;
    }
    return refused;
};

// Read again at once rather than in four seconds: the cancelled mark is the card's answer, and it is already there.
const cancelRun = async (run: DevRebuildRun, slug: string, hostId: string): Promise<string | undefined> => {
    const refused = await pull(hostId, `dev-rebuild-cancel`);
    if (refused === undefined && rebuildRunning(run.phase)) {
        follow(slug, hostId);
    }
    return refused;
};

export function useDevRebuild(slug: string): DevRebuildFollower {
    const run = runFor(slug);

    // The RUN is module state because the build outlives this component; the CLOCK that draws it is not, because a
    // second only needs counting while somebody is reading it. Idle cards write nothing and re-render nothing.
    const now = useNow(() => rebuildRunning(run.phase), TICK_MS);

    const start = async (hostId: string): Promise<void> => {
        stop(slug);
        // A build this browser started has a first stage it watched begin, which is the one thing an adopted run lacks.
        Object.assign(run, idleRun(), { phase: "starting", startedAt: Date.now(), heardAt: Date.now(), stageAt: { compile: Date.now() } });
        mark(slug);
        storeValue(markerKey(slug), String(run.startedAt));
        removeStoredValue(restartKey(slug));
        try {
            const result = await runDeviceCommand(hostId, `dev-rebuild`);
            if (!result.ok) {
                // Turned away because a rebuild is already going there (the guard's exit, not the device's own refusal):
                // that one is the answer, so the card shows it, with its cancel and restart levers, rather than a
                // failure with nothing to act on.
                if (result.refused || !(await adoptRunning(run, slug, hostId))) {
                    settle(run, slug, "failed", result.message);
                }
                return;
            }
            run.phase = "building";
            follow(slug, hostId);
        } catch (error) {
            settle(run, slug, "failed", error instanceof Error ? error.message : t(`sandbox.useDevRebuild.couldntReachDevice`));
        }
    };

    // Two ways a run exists that this component never started: a marker from before a reload or the swap, and a log
    // still growing because someone ran the rebuild in a terminal. One read of the machine settles both.
    const adopt = (hostId: string): void => {
        if (rebuildRunning(run.phase) || timers.has(slug)) {
            return;
        }
        const marker = Number(storedValue(markerKey(slug)) ?? Number.NaN);
        if (Number.isFinite(marker) && Date.now() - marker < MARKER_GOOD_FOR_MS) {
            // A reload in the restart step resumes that step on the clock it already had: the same silence, still
            // counting, rather than a fresh one.
            const restart = restartOf(slug, marker);
            Object.assign(run, idleRun(), {
                phase: "building",
                startedAt: marker,
                heardAt: restart?.heardAt ?? Date.now(),
                stageAt: restart?.stageAt ?? { compile: marker },
                swapAssumed: restart?.assumed ?? false,
            });
            if (restart !== undefined) {
                reach(run, "swap");
                fill(run, stageStart("swap"));
            }
            mark(slug);
            follow(slug, hostId);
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
        hold: (hostId) => setHold(run, hostId, true),
        release: (hostId) => setHold(run, hostId, false),
        cancel: (hostId) => cancelRun(run, slug, hostId),
        dismiss: () => {
            if (!rebuildRunning(run.phase)) {
                forgetRetirement(slug);
                Object.assign(run, idleRun());
            }
        },
    };
}
