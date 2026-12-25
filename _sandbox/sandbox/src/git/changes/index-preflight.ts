import { INDEX_RUN_BYTE_LIMIT, INDEX_RUN_FILE_LIMIT, type IndexRunDir, type IndexRunHold } from "@intentic/sandbox-contract/schemas/git/index-run";
import { sizesOnDisk } from "./scratch.js";

// The stage run's guardrail (index-run.ts): whether what a stage would take is big enough to ask about first, and if so
// which top-level directories make it big. Read from the path list the stage resolves anyway, so the count is exact.

// How many directories the question names; past a handful a list stops being read.
const NAMED_DIRS = 5;

// The top-level directory a repository-relative path sits under; "" for a file at the root.
const topDirOf = (path: string): string => {
    const slash = path.indexOf("/");
    return slash === -1 ? "" : path.slice(0, slash);
};

// The directories biggest first, by bytes when measured and by files otherwise.
const largestDirs = (paths: readonly string[], sizes: ReadonlyMap<string, number> | undefined): IndexRunDir[] => {
    const dirs = new Map<string, { files: number; bytes: number }>();
    for (const path of paths) {
        const entry = dirs.get(topDirOf(path)) ?? { files: 0, bytes: 0 };
        entry.files += 1;
        entry.bytes += sizes?.get(path) ?? 0;
        dirs.set(topDirOf(path), entry);
    }
    return [...dirs.entries()]
        .map(([dir, { files, bytes }]): IndexRunDir => (sizes === undefined ? { dir, files } : { dir, files, bytes }))
        .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || b.files - a.files)
        .slice(0, NAMED_DIRS);
};

// What to hold a stage of `paths` for, or undefined when it may go ahead. Over the file limit sizes go unmeasured: the
// count alone decides, and stat-ing tens of thousands of files would cost what the guardrail is there to spare.
export const stageHold = async (dir: string, paths: readonly string[]): Promise<IndexRunHold | undefined> => {
    if (paths.length > INDEX_RUN_FILE_LIMIT) {
        return { files: paths.length, dirs: largestDirs(paths, undefined) };
    }
    const sizes = await sizesOnDisk(dir, paths);
    const bytes = [...sizes.values()].reduce((total, size) => total + size, 0);
    return bytes > INDEX_RUN_BYTE_LIMIT ? { files: paths.length, bytes, dirs: largestDirs(paths, sizes) } : undefined;
};
