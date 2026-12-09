import { errorMessage } from "@intentic/base/errors";
import type { CiFleetPass, CiRunner } from "@intentic/sandbox-contract/schemas/ci-fleet";
import type { Rounds } from "../../device/sandbox-rounds/ic-rounds.js";
import { startRounds } from "../../device/sandbox-rounds/ic-rounds.js";
import { runnerRetryMs } from "../../device/sandbox-rounds/runner-keeper.js";
import { type FleetContext, keptPass } from "../context.js";
import { readWorkers } from "../discover.js";
import { DISK_HOLD_FLAG } from "../paths.js";
import { systemctl } from "../units.js";
import { type DiskHoldState, type DiskRound, diskBusy, diskLeftStopped, diskRound, type HoldActs, holdSummary, newDiskHoldState } from "./disk-hold.js";
import { stopStrayContainers } from "./stray-containers.js";

/* THE KEEPER: every minute, a runner unit that is down (`inactive` or `failed`) and that nobody holds down is started.
   The runner units carry no Restart=, so a listener that exited (a crash, a network drop it gave up on, a self-update
   that failed halfway) stayed down until somebody noticed; setup-wsl-fleet.ps1's reconciler closed that gap on omen
   every three minutes from Windows, and a native Linux host had nothing. Left alone:
   - a runner held down on purpose: stopped from the board, drained, or paused by wsl-workers.sh for a Windows smoke job;
   - one draining, whose stop is the drain's to make, and one busy, which is up whatever its unit says;
   - one whose unit is gone from systemd (`not-installed`): only re-registering, or its own `svc.sh install`, brings it
     back, so it is said once a stretch, never retried.
   A start that does not bring the runner back makes the next wait longer, ten minutes doubling to four hours as the
   sandbox runners' keeper waits (runner-keeper.ts), so a runner broken for good costs a start every few hours, not a
   storm. Each standing verdict is said to the log once, when it changes; the status keeps every runner's current one.
   While the host drive is under its floor (disk-hold.ts) the keeper starts nothing and stops every idle runner that is
   up, so none takes a new job; a busy one is stopped on the round after its job ends. Each round also stops a job
   container left running after its job, its runner idle for two rounds (stray-containers.ts). */

const KEEPER_EVERY_MS = 60_000;
// The first round after the service starts: past the runners' own start at boot.
const KEEPER_FIRST_MS = 30_000;

// What the keeper remembers of one runner between rounds: starts that did not bring it back, and when the next may be.
export interface KeeperWatch {
    tries: number;
    retryAt: number;
}

export interface KeeperState {
    readonly watches: Map<string, KeeperWatch>;
    // The verdict last said per runner, so a standing one is said once.
    readonly said: Map<string, string>;
    readonly disk: DiskHoldState;
    // The job containers last round found running with no job on their runner.
    readonly strays: Set<string>;
}

// `diskFlag` is where the disk hold is written while it stands; a test points it at a temp folder.
export const newKeeperState = (diskFlag: string = DISK_HOLD_FLAG): KeeperState => ({ watches: new Map(), said: new Map(), disk: newDiskHoldState(diskFlag), strays: new Set() });

// What one round decides for one runner.
export type KeeperVerdict =
    | { readonly kind: "up" }
    | { readonly kind: "leave"; readonly why: string }
    | { readonly kind: "start" }
    | { readonly kind: "wait"; readonly until: number }
    // The host drive is under its floor: an idle runner that is up is stopped, and one down or busy is left as it is.
    | { readonly kind: "stop"; readonly drive: string }
    | { readonly kind: "disk"; readonly why: string; readonly busy: boolean };

const DOWN = new Set(["inactive", "failed"]);

const minutes = (ms: number): string => `${Math.max(1, Math.round(ms / 60_000))} min`;

// Why a runner the keeper will not start is down, or undefined for one it may start (or that is up).
const leftAlone = (runner: CiRunner): string | undefined => {
    if (runner.held !== undefined) {
        return `${runner.name} is held down (${runner.held}); left stopped`;
    }
    if (runner.draining) {
        return `${runner.name} is draining; its stop is the drain's`;
    }
    if (runner.state === "not-installed") {
        return `${runner.name}'s unit (${runner.unit}) is gone from systemd, which the keeper cannot fix: register it again, or run its own \`sudo ./svc.sh install\` in ${runner.dir}`;
    }
    if (runner.state === "unknown") {
        return `${runner.name}'s unit is in a state this keeper does not know; left as it is`;
    }
    return undefined;
};

/** One runner's verdict, pure over what discovery read, what the keeper remembers and, while the disk hold stands, the
 *  drive it stands for. */
export const keeperVerdict = (runner: CiRunner, watch: KeeperWatch | undefined, now: number, diskHeld?: string): KeeperVerdict => {
    const why = leftAlone(runner);
    if (why !== undefined) {
        return { kind: "leave", why };
    }
    if (diskHeld !== undefined) {
        if (runner.busy) {
            return { kind: "disk", why: diskBusy(runner.name, diskHeld), busy: true };
        }
        return DOWN.has(runner.state) ? { kind: "disk", why: diskLeftStopped(runner.name, diskHeld), busy: false } : { kind: "stop", drive: diskHeld };
    }
    if (runner.busy || !DOWN.has(runner.state)) {
        return { kind: "up" };
    }
    if (watch !== undefined && now < watch.retryAt) {
        return { kind: "wait", until: watch.retryAt };
    }
    return { kind: "start" };
};

// Says a standing line to the log only when it differs from the last said for that runner.
const sayOnce = (context: FleetContext, state: KeeperState, name: string, line: string): void => {
    if (state.said.get(name) !== line) {
        state.said.set(name, line);
        context.log(`keeper: ${line}`);
    }
};

const startOne = async (context: FleetContext, state: KeeperState, runner: CiRunner, now: number): Promise<string> => {
    const tries = (state.watches.get(runner.name)?.tries ?? 0) + 1;
    state.watches.set(runner.name, { tries, retryAt: now + runnerRetryMs(tries) });
    const release = context.busy.hold();
    try {
        await systemctl(context, "start", runner.unit);
        return `started ${runner.name} (its unit was ${runner.state}; start ${tries}, the next no sooner than ${minutes(runnerRetryMs(tries))} if it does not stay up)`;
    } catch (error) {
        return `could not start ${runner.name} (start ${tries}, again in ${minutes(runnerRetryMs(tries))}): ${errorMessage(error)}`;
    } finally {
        release();
    }
};

// An idle runner stopped for the disk, asked once more whether a job reached it since discovery: a stop under a job
// cancels it.
const stopOne = async (context: FleetContext, state: KeeperState, runner: CiRunner, drive: string, acts: HoldActs): Promise<string> => {
    state.watches.delete(runner.name);
    const release = context.busy.hold();
    try {
        if ((await readWorkers(context.sys)).has(runner.dir)) {
            state.said.set(runner.name, diskBusy(runner.name, drive));
            acts.busy.push(runner.name);
            return diskBusy(runner.name, drive);
        }
        await systemctl(context, "stop", runner.unit);
        // its next round's verdict, said here in the hold's summary instead
        state.said.set(runner.name, diskLeftStopped(runner.name, drive));
        acts.stopped.push(runner.name);
        return `stopped ${runner.name} so it takes no new job while ${drive} is low on free space`;
    } catch (error) {
        const line = `could not stop ${runner.name} while ${drive} is low on free space (again next round): ${errorMessage(error)}`;
        sayOnce(context, state, runner.name, line);
        return line;
    } finally {
        release();
    }
};

// One runner: its line for the pass, or undefined for one that is up and has nothing to say.
const keepOne = async (context: FleetContext, state: KeeperState, runner: CiRunner, now: number, disk: DiskRound, acts: HoldActs): Promise<string | undefined> => {
    const verdict = keeperVerdict(runner, state.watches.get(runner.name), now, disk.holding);
    switch (verdict.kind) {
        case "up": {
            const watched = state.watches.delete(runner.name);
            state.said.delete(runner.name);
            if (watched) {
                context.log(`keeper: ${runner.name} is back up`);
            }
            return undefined;
        }
        case "leave":
            sayOnce(context, state, runner.name, verdict.why);
            return verdict.why;
        case "wait": {
            const line = `${runner.name} is still ${runner.state} after a start; the next start waits until ${new Date(verdict.until).toISOString()}`;
            sayOnce(context, state, runner.name, line);
            return line;
        }
        case "start": {
            const line = await startOne(context, state, runner, now);
            state.said.set(runner.name, line);
            context.log(`keeper: ${line}`);
            return line;
        }
        case "stop":
            return await stopOne(context, state, runner, verdict.drive, acts);
        case "disk":
            // a change goes into the hold's summary line, said once for the round
            if (state.said.get(runner.name) !== verdict.why) {
                state.said.set(runner.name, verdict.why);
                (verdict.busy ? acts.busy : acts.down).push(runner.name);
            }
            return verdict.why;
    }
};

/** One round over every runner; the pass it makes goes to the status as `keeper`. */
export const keeperRound = async (context: FleetContext, state: KeeperState): Promise<CiFleetPass> => {
    const { runners } = await context.discover();
    const now = context.sys.now();
    const names = new Set(runners.map((runner) => runner.name));
    // A runner gone from the computer takes what was remembered of it, so a reused name starts fresh.
    for (const name of [...state.watches.keys(), ...state.said.keys()]) {
        if (!names.has(name)) {
            state.watches.delete(name);
            state.said.delete(name);
        }
    }
    const disk = await diskRound(context, state.disk);
    const acts: HoldActs = { stopped: [], busy: [], down: [] };
    const lines: string[] = disk.line === undefined ? [] : [disk.line];
    for (const runner of runners) {
        // one systemctl at a time: each start and stop is systemd's own, and a round is a handful of runners
        const line = await keepOne(context, state, runner, now, disk, acts);
        if (line !== undefined) {
            lines.push(line);
        }
    }
    lines.push(...(await stopStrayContainers(context, runners, state.strays)));
    if (disk.holding !== undefined && (disk.began || acts.stopped.length + acts.busy.length + acts.down.length > 0)) {
        context.log(`keeper: ${holdSummary(disk, acts)}`);
    }
    const pass: CiFleetPass = { at: new Date(now).toISOString(), dryRun: false, freedBytes: 0, lines };
    await context.status.update({ keeper: keptPass(pass) });
    return pass;
};

export const startKeeper = (context: FleetContext): Rounds => {
    if (!context.config.keeper.enabled) {
        return { stop: () => undefined, running: () => false };
    }
    const state = newKeeperState();
    return startRounds("keeper", context.log, KEEPER_FIRST_MS, () => KEEPER_EVERY_MS, async () => {
        await keeperRound(context, state);
    });
};
