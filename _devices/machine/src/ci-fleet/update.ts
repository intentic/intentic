import { rm } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { readJsonIfExists, writeFileAtomic } from "@intentic/base/fs";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { z } from "zod";
import type { TrialSubject } from "../agent-trial.js";
import type { Rounds } from "../device/sandbox-rounds/ic-rounds.js";
import { startRounds } from "../device/sandbox-rounds/ic-rounds.js";
import { runsFrom } from "../installed.js";
import { publishedVersion } from "../release.js";
import { realUpgradeExec, runUpgrade, type UpgradeExec, upgradeMessage } from "../upgrade.js";
import type { FleetContext } from "./context.js";
import { FLEET_BINARY, FLEET_STATE_DIR } from "./paths.js";

/* THE SERVICE FOLLOWS THE RELEASES BY ITSELF (2026-12-22), and through a signed release only. Until then it moved only
   when the person's agent said its own version (`hello`, on each status read). On omen nothing said it: the distro's
   agent had not run since 12-07, so the service sat at 1.441.1 for nine days and thirty releases while its fixes were
   published. It now asks the release channel every hour and takes what is newer than itself; a `hello` naming a newer
   version only brings that forward, so a fresh install does not wait for the hour. An older agent beside it is no reason
   to go back.

   The update is the agent's own (upgrade.ts), over the root-owned copy: checked against the release's signed SHA256SUMS,
   asked its version before and after it lands, the copy it replaced kept as `.previous`. The service exits once nothing
   it does is mid-way, and systemd starts the new one, which is on the agent's trial too (agent-trial.ts, `fleetTrial`):
   one that keeps stopping is put back to the copy kept, and its release skipped until a newer one is published. An update
   that failed is not tried again for an hour.

   A BUILD FROM SOURCE, installed by hand with `--binary`, is a loan as the agent's own is (upgrade.ts
   SOURCE_BUILD_LEASE_MS). `"updates": false` in fleet.json leaves the channel alone. */

const RETRY_MS = 60 * 60_000;
const CHECK_EVERY_MS = 60 * 60_000;
// Past the start's own burst: the runners, Docker and the first pass.
const CHECK_FIRST_MS = 5 * 60_000;

const SkippedSchema = z.object({ version: z.string() });
const skippedPath = (dir: string): string => join(dir, "agent-skipped.json");
const skippedRelease = async (dir: string): Promise<string | undefined> => (await readJsonIfExists(skippedPath(dir), SkippedSchema))?.version;

/** The service's own copy of the agent on trial. Its files are in the state folder every host has, never the one its
 *  settings name: a release that cannot read those settings is one to go back from. */
export const fleetTrial = (agent: string = FLEET_BINARY, dir: string = FLEET_STATE_DIR): TrialSubject => ({
    dir,
    agent,
    beside: [],
    runsHere: () => runsFrom(agent),
    skip: async (version) => await writeFileAtomic(skippedPath(dir), JSON.stringify({ version })),
    unskip: async (version) => {
        if ((await skippedRelease(dir)) === version) {
            await rm(skippedPath(dir), { force: true });
        }
    },
});

export interface Updater {
    // The person's agent said its version.
    readonly heard: (version: string) => void;
    // Asks the release channel now, and settles once what it led to is done.
    readonly check: () => Promise<void>;
}

// Where a release comes from and how it lands; a test hands its own.
export interface UpdaterSeams {
    readonly published: () => Promise<string | undefined>;
    // The release that kept stopping here (`fleetTrial`).
    readonly skipped: () => Promise<string | undefined>;
    readonly exec: UpgradeExec;
}

const nothingComesUp = async (): Promise<undefined> => await Promise.resolve(undefined);

export const createUpdater = (context: FleetContext, own: string, exit: () => void, seams?: UpdaterSeams): Updater => {
    const say = (line: string): void => context.log(`update: ${line}`);
    const from: UpdaterSeams = seams ?? {
        published: async () => await publishedVersion(),
        skipped: async () => await skippedRelease(FLEET_STATE_DIR),
        // Nothing to restart from here: this process is what runs it, and leaves for systemd to start the new one.
        exec: realUpgradeExec(nothingComesUp, nothingComesUp, say, FLEET_BINARY),
    };
    const failed = new Map<string, number>();
    // One at a time, and none after one that landed: this process is on its way out then.
    let underway = false;
    const consider = async (version: string): Promise<void> => {
        const last = failed.get(version);
        if (underway || version === DEV_VERSION || (last !== undefined && context.sys.now() - last < RETRY_MS)) {
            return;
        }
        underway = true;
        let landed = false;
        try {
            const outcome = (await from.skipped()) === version ? undefined : await runUpgrade(from.exec, version, own, false, say);
            landed = outcome?.kind === "upgraded";
            if (outcome?.kind === "failed") {
                failed.set(version, context.sys.now());
                say(`could not take v${version}, staying on v${own}. ${upgradeMessage(outcome)}`);
            }
        } finally {
            underway = landed;
        }
        if (landed) {
            say(`v${version} replaces v${own}; restarting once idle`);
            // The moment the last request or pass lets go (context.ts `busy`).
            void context.busy.idle().then(exit);
        }
    };
    return {
        heard: (version) => void consider(version).catch((error: Error) => context.log(`update: could not look at v${version}: ${errorMessage(error)}`)),
        check: async () => {
            if (!context.config.updates) {
                return;
            }
            const published = await from.published();
            if (published !== undefined) {
                await consider(published);
            }
        },
    };
};

export const startUpdates = (context: FleetContext, updater: Pick<Updater, "check">): Rounds =>
    startRounds("update", context.log, CHECK_FIRST_MS, () => CHECK_EVERY_MS, async () => await updater.check());
