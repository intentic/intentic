import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { PressureRelief } from "../../../system/resources/storage/disk-pressure.js";
import { sameFilesystem } from "../../../system/resources/storage/pressure-reliefs.js";
import { namedByProgram, readRunningPrograms, type RunningProgram } from "../../../system/resources/storage/running-programs.js";
import { disposable, findBuildOutputs, isCargoTarget, removeQuietly } from "./build-outputs.js";
import { mainCheckouts, rustBuildRunning } from "./main-incremental.js";

// THE MAIN CHECKOUT'S BUILD PROFILES NOBODY USES (2026-12-22). A settled checkout's build output goes hours after it goes
// quiet; the main checkout only ever gave up its `incremental/`, and the rest stood for good: on shinobi 47 GB of one
// repository's `target/`, four of its profiles last built or run 40 to 48 days before. A profile (`debug`, `release`,
// `wasm32-unknown-unknown/fast`) is what goes, whole and only when nothing in it was built, read by a build or run for
// STALE_PROFILE_MS; one still in use keeps everything. The next build of it compiles it again, which is the whole cost.
//
// WHAT COUNTS AS USE. Cargo rewrites a unit's fingerprint when it compiles it and reads it on every build that finds it
// fresh, and a binary at the profile's top is read when it runs. The volumes are mounted `relatime`, which moves an
// access time once a day at least, plenty for a week's rule. On a volume mounted `noatime` only the writes count, so a
// profile run but not built for a week goes and is built again.

const DAY_MS = 24 * 60 * 60_000;
export const STALE_PROFILE_MS = 7 * DAY_MS;

// How long a pass that found nothing stale is believed: the watch asks every minute while the disk is short, and a
// profile's age does not move by the minute.
const LOOK_AGAIN_MS = 60 * 60_000;

const list = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];

const foldersIn = async (dir: string): Promise<string[]> => (await list(dir)).filter((entry) => entry.isDirectory()).map((entry) => join(dir, entry.name));

// Where a profile keeps its fingerprints: `.fingerprint/<package>-<hash>/`, or cargo 1.100's `build/<package>/<hash>/fingerprint/`.
async function* fingerprintDirs(profile: string): AsyncGenerator<string> {
    yield* await foldersIn(join(profile, ".fingerprint"));
    for (const pkg of await foldersIn(join(profile, "build"))) {
        for (const unit of await foldersIn(pkg)) {
            yield join(unit, "fingerprint");
        }
    }
}

// Whether any file right in `dir` was written or read since `since`.
const touchedSince = async (dir: string, since: number): Promise<boolean> => {
    for (const entry of await list(dir)) {
        const info = entry.isFile() ? await stat(join(dir, entry.name)).catch(undefinedIfMissing) : undefined;
        if (info !== undefined && Math.max(info.mtimeMs, info.atimeMs) >= since) {
            return true;
        }
    }
    return false;
};

/** Whether a Cargo profile folder was built, found fresh or run since `since`; the first sign of it answers. */
const profileUsedSince = async (profile: string, since: number): Promise<boolean> => {
    if (await touchedSince(profile, since)) {
        return true;
    }
    for await (const dir of fingerprintDirs(profile)) {
        if (await touchedSince(dir, since)) {
            return true;
        }
    }
    return false;
};

const isProfile = async (dir: string): Promise<boolean> => {
    const names = new Set((await list(dir)).map((entry) => entry.name));
    return names.has(".cargo-lock") || names.has(".fingerprint");
};

// A target's profiles: `<target>/<profile>`, and `<target>/<triple>/<profile>` for a cross build.
const profilesIn = async (target: string): Promise<string[]> => {
    const found: string[] = [];
    for (const first of await foldersIn(target)) {
        if (await isProfile(first)) {
            found.push(first);
            continue;
        }
        for (const second of await foldersIn(first)) {
            if (await isProfile(second)) {
                found.push(second);
            }
        }
    }
    return found;
};

export interface MainStaleOutputDeps {
    readonly workspaceRoot: string;
    readonly historyRoot: string;
    readonly now: () => number;
    readonly programs?: () => Promise<readonly RunningProgram[]>;
    readonly remove?: (path: string) => Promise<void>;
}

// Every stale profile of the workspace's own repositories, never one a running program stands in or was started from.
const staleProfiles = async (deps: MainStaleOutputDeps, programs: readonly RunningProgram[]): Promise<string[]> => {
    const since = deps.now() - STALE_PROFILE_MS;
    const stale: string[] = [];
    for (const checkout of await mainCheckouts(deps.workspaceRoot)) {
        for (const output of await findBuildOutputs(checkout)) {
            if (!(await isCargoTarget(output)) || !(await disposable(checkout, output))) {
                continue;
            }
            for (const profile of await profilesIn(output)) {
                if (!namedByProgram(programs, profile) && !(await profileUsedSince(profile, since))) {
                    stale.push(profile);
                }
            }
        }
    }
    return stale;
};

/** Stale profiles gone while no Cargo or rustc runs anywhere, one at a time until `enough`; the watch asks again (main-incremental.ts). */
export const mainStaleOutputRelief = (deps: MainStaleOutputDeps): PressureRelief => {
    let nothingAt = Number.NEGATIVE_INFINITY;
    return {
        name: "main checkout's build profiles unused for a week",
        free: async (enough) => {
            if (deps.now() - nothingAt < LOOK_AGAIN_MS || !(await sameFilesystem(deps.workspaceRoot, deps.historyRoot))) {
                return 0;
            }
            const programs = await (deps.programs ?? readRunningPrograms)();
            if (rustBuildRunning(programs)) {
                return undefined;
            }
            const stale = await staleProfiles(deps, programs);
            if (stale.length === 0) {
                nothingAt = deps.now();
                return 0;
            }
            let removed = 0;
            for (const profile of stale) {
                if (await enough()) {
                    break;
                }
                await (deps.remove ?? removeQuietly)(profile);
                removed += 1;
            }
            return removed;
        },
    };
};
