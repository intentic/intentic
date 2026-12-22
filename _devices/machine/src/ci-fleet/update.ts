import { chmod, rename, rm, stat } from "node:fs/promises";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { DEV_VERSION, isNewer } from "@intentic/sandbox-contract/state/versions";
import type { Rounds } from "../device/sandbox-rounds/ic-rounds.js";
import { startRounds } from "../device/sandbox-rounds/ic-rounds.js";
import { agentAssetName, agentAssetUrl, downloadAsset, publishedVersion } from "../release.js";
import { verifyReleaseFiles } from "../release/release-verify.js";
import { SOURCE_BUILD_LEASE_MS } from "../upgrade.js";
import type { FleetContext } from "./context.js";
import { FLEET_BINARY } from "./paths.js";

/* THE SERVICE FOLLOWS THE RELEASES BY ITSELF (2026-12-22), and through a signed release only. Until then it moved only
   when the person's agent said its own version (`hello`, on each status read). On omen nothing said it: the distro's
   agent had not run since 12-07, so the service sat at 1.441.1 for nine days and thirty releases while its fixes were
   published. It now asks the release channel every hour and takes what is newer than itself; a `hello` naming a newer
   version only brings that forward, so a fresh install does not wait for the hour. It never goes back: an older agent
   beside it is no reason to.

   The release's binary is downloaded here and checked against the release's signed SHA256SUMS (release-verify.ts, as every
   binary the agent installs is checked), then run once for its version, before it replaces the root-owned copy; the service
   exits once nothing it does is mid-way, and systemd starts the new one. The copy it replaced stays beside it as
   `.previous`. A version that failed is not tried again for an hour.

   A BUILD FROM SOURCE, installed by hand with `--binary`, is a loan as the agent's own is (upgrade.ts
   SOURCE_BUILD_LEASE_MS): it holds the host for a week from when it was installed, then the published release takes over.
   `"updates": false` in fleet.json leaves the channel alone. */

const RETRY_MS = 60 * 60_000;
const CHECK_EVERY_MS = 60 * 60_000;
// Past the start's own burst: the runners, Docker and the first pass.
const CHECK_FIRST_MS = 5 * 60_000;
const PROBE_MS = 60_000;

export interface Updater {
    // The person's agent said its version.
    readonly heard: (version: string) => void;
    // Asks the release channel now, and settles once what it led to is done.
    readonly check: () => Promise<void>;
}

// Where a release comes from; a test hands its own.
export interface UpdaterSeams {
    readonly published: () => Promise<string | undefined>;
    // Puts the release's binary at `path` and answers how it was checked.
    readonly fetch: (version: string, path: string) => Promise<string>;
    // How long ago the installed binary was put there; undefined when it cannot be read.
    readonly installedAgeMs: () => Promise<number | undefined>;
}

const fetchSigned = async (version: string, path: string): Promise<string> => {
    await downloadAsset(agentAssetUrl(version), path);
    return await verifyReleaseFiles(version, [{ name: agentAssetName(), path }]);
};

/** Whether `version` replaces the service's own: a newer release, or any release once a source build's week is over. Pure. */
export const takes = (own: string, version: string, installedAgeMs: number | undefined): boolean => {
    if (version === DEV_VERSION) {
        return false;
    }
    return own === DEV_VERSION ? installedAgeMs !== undefined && installedAgeMs >= SOURCE_BUILD_LEASE_MS : isNewer(version, own);
};

export const createUpdater = (context: FleetContext, own: string, exit: () => void, binary: string = FLEET_BINARY, seams?: UpdaterSeams): Updater => {
    const from: UpdaterSeams = seams ?? {
        published: async () => await publishedVersion(),
        fetch: fetchSigned,
        installedAgeMs: async () => {
            const stats = await stat(binary).catch(undefinedIfMissing);
            return stats === undefined ? undefined : context.sys.now() - stats.mtimeMs;
        },
    };
    const tried = new Map<string, number>();
    let underway = false;
    const update = async (version: string): Promise<void> => {
        const next = `${binary}.next`;
        try {
            const signed = await from.fetch(version, next);
            await chmod(next, 0o755);
            const probe = await context.sys.run(next, ["version"], { timeoutMs: PROBE_MS });
            if (probe.status !== 0 || probe.stdout.trim() !== version) {
                throw new Error(`the downloaded binary answers ${JSON.stringify(probe.stdout.trim())} for its version here`);
            }
            await rm(`${binary}.previous`, { force: true });
            await rename(binary, `${binary}.previous`).catch(undefinedIfMissing);
            await rename(next, binary);
            context.log(`update: v${version} (${signed}) replaces v${own}; restarting once idle`);
            // The moment the last request or pass lets go (context.ts `busy`).
            void context.busy.idle().then(exit);
        } catch (error) {
            await rm(next, { force: true });
            context.log(`update: could not take v${version}, staying on v${own}: ${errorMessage(error)}`);
        }
    };
    const consider = async (version: string): Promise<void> => {
        const last = tried.get(version);
        if (underway || (last !== undefined && context.sys.now() - last < RETRY_MS)) {
            return;
        }
        underway = true;
        try {
            if (takes(own, version, own === DEV_VERSION ? await from.installedAgeMs() : undefined)) {
                tried.set(version, context.sys.now());
                await update(version);
            }
        } finally {
            underway = false;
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
