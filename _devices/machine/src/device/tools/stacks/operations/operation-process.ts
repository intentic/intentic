import { sleep } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import { runBounded } from "@intentic/base/process";
import type { ExecResult } from "../../../../sync/exec.js";
import { forgetCommand, recordCommand } from "../../command-ledger.js";
import { type HookRunner, hookShell } from "../deploy.js";
import type { Docker } from "../stacks.js";

/* WHAT AN OPERATION RUNS, so that nothing of it outlives the agent unknown. A pull, an `up` or a hook gets a process group
   of its own, and an agent that dies leaves it running (command-ledger.ts says why): the agent that takes the operation
   up must not run a second `up` beside the first. On Linux each is written in the ledger, and the next agent ends what is
   left before it takes anything up. Elsewhere there is no telling a process from another given its number since, so the
   number is kept with the operation and the next agent waits for it to be gone, for a while. */

export interface TrackedRuns {
    // Aborted when the agent stops: what runs is ended, and the operation goes on in the next agent.
    readonly signal: AbortSignal;
    readonly spawned: (pid: number) => void;
}

const tracked = async (
    command: string,
    args: readonly string[],
    options: { readonly cwd?: string | undefined; readonly timeoutMs: number; readonly env?: NodeJS.ProcessEnv | undefined },
    runs: TrackedRuns,
): Promise<ExecResult> => {
    const held: { pid?: number; recorded?: Promise<void> } = {};
    const result = await runBounded(command, args, {
        cwd: options.cwd,
        env: options.env,
        timeoutMs: options.timeoutMs,
        signal: runs.signal,
        onSpawn: (child) => {
            if (child.pid !== undefined) {
                held.pid = child.pid;
                held.recorded = recordCommand(child.pid);
                runs.spawned(child.pid);
            }
        },
    });
    if (held.pid !== undefined) {
        // written down before it can be crossed off
        await held.recorded;
        await forgetCommand(held.pid);
    }
    const spawnCode = errnoCode(result.spawnError);
    const answer: ExecResult = { status: result.exitCode, stdout: result.stdout.text, stderr: `${result.stderr.text}${result.spawnError?.message ?? ""}` };
    return spawnCode === undefined ? answer : { ...answer, spawnCode };
};

export const trackedDocker =
    (runs: TrackedRuns): Docker =>
    async (args, { cwd, timeoutMs, env }) =>
        await tracked("docker", args, { cwd, timeoutMs, env: env === undefined ? undefined : { ...process.env, ...env } }, runs);

export const trackedHook =
    (runs: TrackedRuns): HookRunner =>
    async (script, { cwd, env, timeoutMs }) => {
        const shell = hookShell();
        return await tracked(shell.command, shell.args(script), { cwd, timeoutMs, env: { ...process.env, ...env } }, runs);
    };

const LEFTOVER_WAIT_MS = 2 * 60_000;
const LEFTOVER_LOOK_MS = 500;

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return errnoCode(error) === "EPERM";
    }
};

// Settles once what a dead agent left running is gone, or once it has been waited for long enough: a number given to
// another process since costs that wait and nothing else.
export const leftoverGone = async (pid: number | undefined): Promise<void> => {
    if (pid === undefined || process.platform === "linux") {
        return;
    }
    const until = Date.now() + LEFTOVER_WAIT_MS;
    // allow(product-polling): another process's child says nothing when it ends; bounded, once per operation taken up
    while (alive(pid) && Date.now() < until) {
        await sleep(LEFTOVER_LOOK_MS);
    }
};
