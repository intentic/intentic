import type { ChildProcess } from "node:child_process";

export interface EarlyExit {
    /** The exit code, -1 for one that a signal ended or that never started, undefined while it still runs. */
    readonly ended: number | null | undefined;
    /** Why it never started. */
    readonly unstarted?: string;
}

/** How a process ends within its first moment. Call it in the same tick as the spawn: an exit that comes before anybody
 *  listens is not told again, and a process that ended would pass for one that runs. */
export const earlyExit = (child: ChildProcess, withinMs: number): Promise<EarlyExit> =>
    new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ended: undefined }), withinMs);
        child.once("error", (error) => {
            clearTimeout(timer);
            resolve({ ended: -1, unstarted: error.message });
        });
        child.once("exit", (code, signal) => {
            clearTimeout(timer);
            resolve({ ended: signal === null ? code : -1 });
        });
    });
