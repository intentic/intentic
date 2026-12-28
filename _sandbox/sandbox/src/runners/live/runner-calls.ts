import { ORPCError } from "@orpc/server";
import type { RunnerClient, RunnerHub } from "../runner-peer.js";

/* What every live-view call to a runner shares (2026-11-23): an older runner lacks the door and answers NOT_FOUND, which
   each caller reads as "show what this sandbox has", never as a failure of the whole answer; and a list read across the
   runners waits on none of them for long, since one asleep behind a half-open socket must not hold the editor's list. */

// The enrolled runners, as far as a live view reads them (runner-peer.ts RunnerStore).
export interface RunnerRoster {
    readonly list: () => Promise<readonly { readonly id: string }[]>;
}

// A runner's socket for a person's stop: only the procedures stopOnRunner calls, not the whole turn contract.
// A runner's socket, as far as a live view reads it: its client, and the sentence for one that is away.
export type RunnerSockets = Pick<RunnerHub, "client" | "offline">;
export type RunnerStopSockets = {
    readonly client: (id: string) => Pick<RunnerClient, "stopJob" | "stopWatching"> | undefined;
    readonly offline: (id: string) => string;
};

// How long a list waits on any one runner before leaving it out.
const RUNNER_LIST_MS = 4000;

// Whether a call failed only because the runner is older than the door: its procedure is not there.
export const olderRunner = (error: unknown): boolean => error instanceof ORPCError && error.code === "NOT_FOUND";

/** One act on a runner a person named; a clear refusal when it is away, or older than `what` it is asked for. */
export const actOnRunner = async <C, T>(
    hub: { readonly client: (id: string) => C | undefined; readonly offline: (id: string) => string },
    runner: string,
    what: string,
    act: (client: C) => Promise<T>,
): Promise<T> => {
    const client = hub.client(runner);
    if (client === undefined) {
        throw new ORPCError("SERVICE_UNAVAILABLE", { message: hub.offline(runner) });
    }
    try {
        return await act(client);
    } catch (error) {
        if (olderRunner(error)) {
            throw new ORPCError("PRECONDITION_FAILED", { message: `The runner "${runner}" runs a build older than ${what}; update the runner.` });
        }
        throw error;
    }
};

/** Throws unless `runner` is enrolled here. */
export const assertEnrolled = async (runners: RunnerRoster, runner: string): Promise<void> => {
    if (!(await runners.list()).some((enrolled) => enrolled.id === runner)) {
        throw new ORPCError("NOT_FOUND", { message: `"${runner}" is not one of this sandbox's runners` });
    }
};

// One read from each online runner, each bounded by RUNNER_LIST_MS; a runner that is older, slow or failing is left out.
export const fromEachRunner = async <T>(
    runners: RunnerRoster,
    hub: Pick<RunnerHub, "client">,
    read: (client: RunnerClient, signal: AbortSignal) => Promise<T>,
    warn: (runner: string, error: Error) => void,
): Promise<{ readonly runner: string; readonly value: T }[]> => {
    const answers = await Promise.all(
        (await runners.list()).map(async ({ id }) => {
            const client = hub.client(id);
            if (client === undefined) {
                return undefined;
            }
            try {
                return { runner: id, value: await read(client, AbortSignal.timeout(RUNNER_LIST_MS)) };
            } catch (error) {
                if (!olderRunner(error)) {
                    warn(id, error instanceof Error ? error : new Error(String(error)));
                }
                return undefined;
            }
        }),
    );
    return answers.filter((answer) => answer !== undefined);
};
