import { readdir, stat, statfs } from "node:fs/promises";
import { join, parse } from "node:path";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists, readJsonIfExists } from "@intentic/base/fs";
import { homeDir } from "@intentic/local-agent";
import { CI_DISK_STALE_MS, type CiDisk, type CiDiskReport, CiDiskReportSchema } from "@intentic/sandbox-contract/schemas/ci-disk";
import { CI_DISK_REPORT, FLEET_CONFIG_PATH, FLEET_STATE_DIR } from "../../ci-fleet/paths.js";
import { syncEnvironment } from "../../sync/environment.js";

/* THE HEARTBEAT'S `ciDisk` (2026-12-22): how the disk of a computer that hosts CI runners stands, by this agent's own
   reading and by the last report of the CI fleet service that keeps it (ci-fleet/prune/disk-report.ts). This agent is up
   with nobody signed in and is not the service it reports on, so a service that stopped, or was never installed, is said
   by somebody: the sandbox tells the owner (_sandbox src/hosts/ci-disk/). Only a computer's own side answers: a WSL
   distro's runners are its Windows PC's, whose drive they fill. */

// Where the Windows side finds what the service in the distro writes, and what shows that this PC hosts runners.
const WINDOWS_REPORT_FOLDER = "intentic-ci";
const WINDOWS_RECONCILER = ["intentic", "ci-fleet", "reconcile.ps1"];
const RUNNER_FOLDER = /^actions-runner-/u;

export interface CiDiskPlaces {
    readonly report: string;
    // Any path on the drive the runners fill, and that drive as the owner names it.
    readonly on: string;
    readonly drive: string;
    readonly hostsRunners: () => Promise<boolean>;
}

/** What the runners' own setup leaves on a Windows PC (setup-wsl-fleet.ps1's reconciler and the report's folder). */
export const windowsPlaces = (env: Readonly<Record<string, string | undefined>>): CiDiskPlaces | undefined => {
    const local = env["LOCALAPPDATA"];
    if (local === undefined || local === "") {
        return undefined;
    }
    const root = parse(local).root;
    return {
        report: join(env["ProgramData"] ?? join(root, "ProgramData"), WINDOWS_REPORT_FOLDER, CI_DISK_REPORT),
        on: root === "" ? local : root,
        drive: root === "" ? local : root.replace(/[\\/]+$/u, ""),
        hostsRunners: async () => await pathExists(join(local, ...WINDOWS_RECONCILER)),
    };
};

/** A Linux computer's: the service's own state folder, and its config or a registered runner under this home. */
export const linuxPlaces = ({ home, config, state }: { readonly home: string; readonly config: string; readonly state: string }): CiDiskPlaces => {
    // Remember the last home mtime when no runner folder existed so non-CI Linux hosts skip readdir(home) every minute
    // while home hasn't changed. A newly created `actions-runner-*` folder updates home's mtime immediately.
    let noRunnersAtHomeMtime: number | undefined;
    return {
        report: join(state, CI_DISK_REPORT),
        on: "/",
        drive: "/",
        hostsRunners: async () => {
            if (await pathExists(config)) {
                return true;
            }
            const homeStat = await stat(home).catch(undefinedIfMissing);
            if (homeStat !== undefined && noRunnersAtHomeMtime === homeStat.mtimeMs) {
                return false;
            }
            // a home that cannot be listed shows no runner, and the next reading asks again
            const folders = (await readdir(home).catch((): string[] => [])).filter((name) => RUNNER_FOLDER.test(name));
            if (folders.length === 0) {
                noRunnersAtHomeMtime = homeStat?.mtimeMs;
                return false;
            }
            noRunnersAtHomeMtime = undefined;
            const registered = await Promise.all(folders.map(async (name) => await pathExists(join(home, name, ".runner"))));
            return registered.includes(true);
        },
    };
};

// Cache the parsed disk-report.json by `(path, size, mtimeMs)` since prune updates it every 15 minutes while readCiDisk
// runs every minute.
let cachedReport: { readonly path: string; readonly stamp: string; readonly report: CiDiskReport | undefined } | undefined;

const readCachedReport = async (path: string): Promise<CiDiskReport | undefined> => {
    const info = await stat(path).catch(undefinedIfMissing);
    if (info === undefined) {
        if (cachedReport?.path === path) {
            cachedReport = undefined;
        }
        return undefined;
    }
    const stamp = `${info.size}:${info.mtimeMs}`;
    if (cachedReport !== undefined && cachedReport.path === path && cachedReport.stamp === stamp) {
        return cachedReport.report;
    }
    const report = await readJsonIfExists(path, CiDiskReportSchema);
    cachedReport = { path, stamp, report };
    return report;
};

const placesHere = (): CiDiskPlaces | undefined => {
    if (process.platform === "win32") {
        return windowsPlaces(process.env);
    }
    if (process.platform !== "linux" || syncEnvironment().wsl) {
        return undefined;
    }
    return linuxPlaces({ home: homeDir(), config: FLEET_CONFIG_PATH, state: FLEET_STATE_DIR });
};

/** One reading; undefined on a computer that hosts no runners. */
export const readCiDisk = async (places: CiDiskPlaces, now: number): Promise<CiDisk | undefined> => {
    if (!(await places.hostsRunners())) {
        return undefined;
    }
    const [space, report] = await Promise.all([statfs(places.on), readCachedReport(places.report)]);
    const reading: CiDisk = {
        drive: places.drive,
        freeBytes: space.bavail * space.bsize,
        totalBytes: space.blocks * space.bsize,
    };
    if (report === undefined) {
        return reading;
    }
    const at = Date.parse(report.at);
    return { ...reading, report, reportAgeMs: Number.isFinite(at) ? Math.max(0, Math.round(now - at)) : CI_DISK_STALE_MS + 1 };
};

const REFRESH_MS = 60_000;

export interface CiDiskWatch {
    // The last reading, and a new one begun beside the caller when it is old: a drive that stopped answering must not
    // hold a heartbeat.
    readonly current: () => CiDisk | undefined;
}

export const createCiDiskWatch = (deps: {
    readonly read: () => Promise<CiDisk | undefined>;
    readonly log: (message: string) => void;
    readonly now?: () => number;
}): CiDiskWatch => {
    const now = deps.now ?? Date.now;
    let held: CiDisk | undefined;
    let askedAt = Number.NEGATIVE_INFINITY;
    let reading = false;
    let failed = false;
    const refresh = async (): Promise<void> => {
        try {
            held = await deps.read();
            failed = false;
        } catch (error) {
            // Said once until one reads: an old reading would tell the sandbox a full drive has room.
            held = undefined;
            if (!failed) {
                failed = true;
                deps.log(`ci disk: could not read how this computer's CI disk stands (${errorMessage(error)}); trying again every minute`);
            }
        } finally {
            reading = false;
        }
    };
    return {
        current: () => {
            if (!reading && now() - askedAt >= REFRESH_MS) {
                askedAt = now();
                reading = true;
                void refresh();
            }
            return held;
        },
    };
};

let watch: CiDiskWatch | null | undefined;

/** This computer's reading, shared by every link; undefined where it hosts no runners or has not been read yet. */
export const ciDisk = (log: (message: string) => void): CiDisk | undefined => {
    if (watch === undefined) {
        const places = placesHere();
        watch = places === undefined ? null : createCiDiskWatch({ read: async () => await readCiDisk(places, Date.now()), log });
    }
    return watch?.current();
};

/** Whether the CI fleet service keeps this drive: its report is there and young. */
export const keptByFleet = (disk: CiDisk | undefined): boolean => disk?.report !== undefined && (disk.reportAgeMs ?? Number.POSITIVE_INFINITY) <= CI_DISK_STALE_MS;
