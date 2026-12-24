import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

// When compiled code was written, which is how two builds with one version are told apart (version.ts buildId).

// Written beside the code and never run: more than half of a compiled tree's files.
const NOT_CODE = /\.d\.ts$|\.map$/u;

// A file's mtime in epoch ms, undefined where there is none: a file that vanished mid-walk is not part of the build.
const mtimeMs = (path: string): number | undefined => {
    try {
        // allow(daemon-sync-io): once per start and answer kept (version.ts); one file on a release, a tree only on a checkout.
        return statSync(path).mtimeMs;
    } catch (error) {
        return undefinedIfMissing(error);
    }
};

// Newest mtime of the code under `dir`, in epoch ms, walked recursively; a directory that cannot be read contributes
// nothing rather than throwing.
export const newestMtimeMs = (dir: string): number => {
    let newest = 0;
    let entries;
    try {
        // allow(daemon-sync-io): as above, and only on a checkout or a tree without its entrypoint.
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return newest;
    }
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            newest = Math.max(newest, newestMtimeMs(path));
        } else if (!NOT_CODE.test(entry.name)) {
            newest = Math.max(newest, mtimeMs(path) ?? 0);
        }
    }
    return newest;
};

// When the code under `dir` was built, in epoch ms: a checkout's by its newest file.
// A release is one bundled file, the last the image build writes into the tree (_tools/scripts/image/bundle-daemon.mjs),
// and its version already tells it from every other. So that file's own time stands for the tree's: walking the 11,000
// files beside it took 60 ms of every start, on the event loop, before anything listened (2026-12-24). A tree without
// its entrypoint (a package's own tests) is told by its files, as a checkout's is.
export const builtAtMs = (dir: string, dev: boolean): number => (dev ? undefined : mtimeMs(join(dir, "main.js"))) ?? newestMtimeMs(dir);
