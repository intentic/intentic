import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { DEV_VERSION, isNewer } from "@intentic/sandbox-contract/state/versions";
import { z } from "zod";
import { version } from "../version.js";
import { stateRelPath } from "../state-paths.js";
import { defineDocument } from "./evolution/documents.js";
import { readJsonMarker } from "./plain-files/json-marker.js";

// Stamp of the newest intentic that ran this workspace, moved only forward: its release version, the digest of the
// conversions it ran (store/evolution/documents.ts), and the conversion count builds before the digest compared. The
// boot step reads it before any store opens, and a build writes it once its boot has converged (state-convergence.ts,
// commitState), so a build that never got that far is not what a rolled-back one reads as newer. manifest-problems.ts
// explains a post-rollback schema rejection as a newer file rather than a broken one; json-file.ts refuses to set such
// a file aside; the state plan reports a downgrade when the stamp names a newer release than its own. Read plainly
// and written whole (atomically, so a crash mid-write never leaves a torn stamp that reads as no run recorded), not
// through jsonFile: daemon-only state, written at most once per boot.

// Declared for its shape, which the shape generator freezes; its reader below takes each field only when it is there.
// A stamp from before the digest carries `version` and `engine`, and one from before the engine only `version`.
const NewestRunSchema = z.object({
    version: z.string().optional(),
    // Read by builds before the digest, which report a downgrade when it exceeds their own count: so it never goes down.
    engine: z.number().optional(),
    digest: z.string().optional(),
});
export const newestRunDocument = defineDocument({ path: stateRelPath(".intentic/local/newest-run.json"), schema: NewestRunSchema });

// The reader takes each field it can use and drops the rest one by one, so a stamp with one field of a shape it does
// not know still names the version it carries.
const NewestRunOnDisk = z.object({
    version: z.string().optional().catch(undefined),
    engine: z.number().optional().catch(undefined),
    digest: z.string().optional().catch(undefined),
});

/**
 * Whether the newest release a stamp names is `release` or one before it, for a step that keeps what an older sandbox
 * had: a sandbox stamped with no release (a first boot, or only ever run by a dev build) is a new one. Read as text,
 * since a step runs before the stamp moves.
 */
export const lastRanUpTo = (stamp: string | undefined, release: string): boolean => {
    const ran = stamp === undefined ? undefined : parseJsonWith(stamp, NewestRunOnDisk)?.version;
    return ran !== undefined && ran !== DEV_VERSION && !isNewer(ran, release);
};

// Undefined until recordNewestRun runs; after that, the newest version seen.
let newest: string | undefined;

export const newestRunVersion = (): string | undefined => newest;

// Whether a newer intentic has run this workspace: its files may hold what this build cannot read, and are never
// moved aside or written over whole by it.
export const newerBuildRan = (running: string = version): boolean => newest !== undefined && isNewer(newest, running);

// Whether this build is a rollback over these files: the stamp names a newer release than it. Decided by version alone,
// so a stamp from before the digest reads the same as one after, and a release that retires a document or a step is no
// downgrade of the one before it. A dev build names no release and is never told it is older; a stamp naming no version
// (one holding only an engine count) names no release either, so it reports none.
export const isDowngrade = (running: string = version): boolean => running !== DEV_VERSION && newerBuildRan(running);

export interface NewestRunOptions {
    // The running build's conversion count, stamped beside its version for the builds that still compare it.
    readonly engine?: number;
    // The running build's conversion digest, stamped beside its version.
    readonly digest?: string;
    // False for a daemon that may not converge this workspace (a guest): it learns the stamp and writes nothing.
    readonly write?: boolean;
}

export const recordNewestRun = async (workspaceRoot: string, running: string = version, options: NewestRunOptions = {}): Promise<void> => {
    const path = join(workspaceRoot, newestRunDocument.path);
    // Absent or unreadable both read as no run recorded; re-established below.
    const recorded = (await readJsonMarker(path, NewestRunOnDisk)) ?? {};
    newest = recorded.version;
    if (options.write === false || running === DEV_VERSION || (recorded.version !== undefined && !isNewer(running, recorded.version))) {
        return;
    }
    newest = running;
    const engine = Math.max(recorded.engine ?? 0, options.engine ?? 0);
    try {
        await writeFileAtomic(path, `${JSON.stringify({ version: running, engine, ...(options.digest === undefined ? {} : { digest: options.digest }) }, undefined, 2)}\n`);
    } catch {
        // A workspace that cannot be written loses nothing but the better sentence.
    }
};

// Test seam, like clearManifestProblems: the stamp cache is module state.
export const clearNewestRun = (): void => {
    newest = undefined;
};
