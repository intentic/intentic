import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { clientFor } from "../harness/route-client.testing.js";
import { until } from "./engine/engine.testing.js";
import { type StandingDaemon, standingDaemon } from "./standing-daemon.testing.js";

/** A daemon to copy with, called as the editor calls it. */
export interface CopyDaemon extends StandingDaemon {
    readonly client: ReturnType<typeof clientFor>;
}

export const copyDaemon = async (name: string): Promise<CopyDaemon> => {
    const daemon = await standingDaemon(name);
    return { ...daemon, client: clientFor(daemon.app) };
};

/** A copy's job once it ended. */
export const jobEnded = async ({ client }: CopyDaemon, id: string): Promise<CopyJob> => {
    let job: CopyJob | undefined;
    await until(async () => {
        job = (await client.copies.state()).jobs.find((held) => held.id === id);
        return job?.endedAt !== undefined;
    }, 60_000);
    // SAFETY: `until` ends only once it is there.
    return job as CopyJob;
};
