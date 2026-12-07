import { rm } from "node:fs/promises";
import { pollUntil } from "@intentic/base/async";
import {
    type AutostartKind,
    autostart,
    type CliLauncher,
    cliLauncher,
    livePidRecord,
    type Log,
    type PidRecord,
    releasePidFile,
    spawnDetached,
    stopProcess,
} from "@intentic/local-agent";
import { recordStopped } from "../agent-trial.js";
import { MACHINE_AUTOSTART } from "../autostart/autostart.js";
import { runLogPath, runPidPath } from "../config.js";
import { linkStatePath } from "../device/config.js";
import { readSwaps, swapsUnderway } from "../device/sandbox-rounds/ic-swaps.js";
import { SWAP_WAIT_MAX_MS } from "../device/sandbox-rounds/swap-records.js";
import { attachToWindows, WINDOWS_SUPERVISOR } from "../environments/machine.js";
import { mirrorHeartbeatPath } from "../sync/config.js";
import { recordStopFor } from "./last-exit.js";

// Every start goes through whoever restarts this environment's agent; a bare detached spawn only where nothing does.

export const machineLauncher = (): CliLauncher => cliLauncher("intentic-machine");

const machineAutostart = (log: Log) => autostart(MACHINE_AUTOSTART, machineLauncher(), log);

export const readResident = async (): Promise<PidRecord | undefined> => await livePidRecord(runPidPath);

// Who restarts this process, as stamped beside its pid: the Windows side for a supervised distro, else the login entry.
export type Supervisor = AutostartKind | typeof WINDOWS_SUPERVISOR;

// Long enough for a supervisor's own restart delay (systemd's RestartSec, the Windows side's first rung) and a cold start.
const START_TIMEOUT_MS = 20_000;
const START_POLL_MS = 200;
// A logon task that is still winding down its last instance ignores /run, so the ask is repeated on this cadence.
const START_REASK_MS = 2_000;
// The agent exits within this on SIGTERM; one wedged in a fetch is waited out no longer.
const STOP_TIMEOUT_MS = 5_000;

const waitForResident = async (reask?: () => Promise<unknown>): Promise<PidRecord | undefined> => {
    let held: PidRecord | undefined;
    let askedAt = Date.now();
    const came = async (): Promise<boolean> => {
        held = await readResident();
        if (held === undefined && reask !== undefined && Date.now() - askedAt >= START_REASK_MS) {
            askedAt = Date.now();
            await reask();
        }
        return held !== undefined;
    };
    // allow(product-polling): a one-shot command (`run --start`, a restart) waiting, bounded at START_TIMEOUT_MS, for
    // the agent its supervisor starts; the same loop re-asks a logon task still winding down, which only a timer can do
    await pollUntil(came, { intervalMs: START_POLL_MS, timeoutMs: START_TIMEOUT_MS });
    return held;
};

// Why a stop from outside ends the agent, said in its exit record before the signal (last-exit.ts): the next agent and
// `describe` read it from there.
export interface StopWhy {
    readonly reason: "stopped" | "restart" | "update";
    readonly detail: string;
}

const STOPPED_BY_HAND: StopWhy = { reason: "stopped", detail: "by `intentic-machine run --stop`" };

// Signalled AND gone; the stamps go with it only while no replacement has claimed the pidfile in the meantime.
export const stopResident = async (why: StopWhy = STOPPED_BY_HAND): Promise<number | undefined> => {
    const held = await readResident();
    if (held === undefined) {
        return undefined;
    }
    recordStopFor(held.pid, why.reason, why.detail);
    await stopProcess(held.pid, STOP_TIMEOUT_MS);
    // A stop asked for is no crash, whether or not the agent got to say so (agent-trial.ts).
    await recordStopped(held.pid);
    if (await releasePidFile(runPidPath, held.pid)) {
        await rm(mirrorHeartbeatPath, { force: true });
        await rm(linkStatePath, { force: true });
    }
    return held.pid;
};

const started = (log: Log, held: PidRecord, by: string): void =>
    log(`The agent is running in the background (pid ${held.pid}, ${by}); its log is ${runLogPath}.`);

// A distro whose Windows side has an agent is started by it, so the one supervisor of this environment is the PC's own.
const startThroughWindows = async (log: Log): Promise<boolean> => {
    if (!(await attachToWindows(log))) {
        return false;
    }
    const held = await waitForResident();
    if (held === undefined) {
        log("The Windows side took this distro over, but its agent did not come up here in time; starting it directly.");
        return false;
    }
    started(log, held, "kept running by the Windows side");
    return true;
};

// Idempotent: a live agent already serves everything this environment holds, since it re-reads its config every tick.
export const startResident = async (log: Log): Promise<void> => {
    const running = await readResident();
    if (running !== undefined) {
        return;
    }
    if (await startThroughWindows(log)) {
        return;
    }
    const entry = machineAutostart(log);
    const kind = await entry.register();
    if (await entry.start()) {
        const held = await waitForResident(async () => await entry.start());
        if (held !== undefined) {
            started(log, held, `started by its ${kind} entry`);
            return;
        }
        log(`The ${kind} login entry did not start the agent within ${START_TIMEOUT_MS / 1000}s; starting it directly.`);
    }
    const pid = await spawnDetached(runLogPath, machineLauncher(), MACHINE_AUTOSTART.foregroundArgs);
    log(`machine agent running in the background (pid ${pid}). Details: ${runLogPath}`);
};

// How often a restart held by a swap looks again.
const SWAP_POLL_MS = 5_000;

// A restart of this agent waits out every sandbox mid-cutover here, by ic's own verdict (`ic sandbox swaps`), whichever
// process started the swap: stopping the agent between parking a container and starting its replacement is what left
// sandboxes down. ic calls a cutover interrupted once its heartbeat has been silent for 90 seconds, and then it is no
// reason to wait: the probation watch settles it. The wait is bounded all the same, for a swap that never ends.
export const waitOutSwaps = async (log: Log): Promise<void> => {
    let said = "";
    await pollUntil(
        async () => {
            // Fresh: the gate in front of a restart, where a held answer is not good enough.
            const swapping = swapsUnderway(await readSwaps(undefined, { fresh: true })).join(", ");
            if (swapping !== "" && swapping !== said) {
                log(`Waiting for ${swapping} to finish swapping before the agent restarts…`);
            }
            said = swapping;
            return swapping === "";
        },
        { intervalMs: SWAP_POLL_MS, timeoutMs: SWAP_WAIT_MAX_MS },
    );
};

export const restartResident = async (log: Log, why: StopWhy = { reason: "restart", detail: "by `intentic-machine run`" }): Promise<void> => {
    await waitOutSwaps(log);
    await stopResident(why);
    await startResident(log);
};

// Stops the agent and takes its login entry away. A distro the Windows side supervises is let go by its own exit 0.
export const retireResident = async (log: Log): Promise<void> => {
    await stopResident({ reason: "stopped", detail: "retired: uninstalled, or nothing left to serve here" });
    await machineAutostart(log).unregister();
};

// Made once by the running agent: one starter per environment, so a distro the Windows side runs has no entry of its own.
export const assertSupervisor = async (supervised: boolean, log: Log): Promise<Supervisor> => {
    const entry = machineAutostart(log);
    if (supervised) {
        await entry.unregister();
        return WINDOWS_SUPERVISOR;
    }
    if (await attachToWindows(log)) {
        await entry.unregister();
        return "none";
    }
    return await entry.register({ repair: true });
};
