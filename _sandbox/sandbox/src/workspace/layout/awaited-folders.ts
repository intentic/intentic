import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";

/* A GIT DIR ON /history WHOSE FOLDER IS STILL TO COME. A runner fetches a repository before the folder it belongs in
   exists (runners/mirror/mirror-fetch.ts), now minutes or days before, in the background; the reaper
   (history/git-dir-reaper.ts) takes a git dir with no folder for a deleted repository's. On 2026-12-27 it moved four away
   that way between a runner's first download and the checkout it was for, and they were downloaded again. A note in the git
   dir says it is waited for, until its folder comes or the parent no longer has it (runners/mirror/main-line-follower.ts):
   never until a time, which a runner nobody sends a turn to would outlast, to download everything again. */

const noteIn = (gitDir: string): string => join(gitDir, "intentic-awaits-folder");

/** Notes that `gitDir`, about to be made, belongs to a folder still to come. */
export const awaitFolder = async (gitDir: string): Promise<void> => {
    await mkdir(gitDir, { recursive: true });
    await writeFile(noteIn(gitDir), "");
};

/** Its folder leads to it now, or is not coming: from here on it is judged like any other. */
export const stopAwaitingFolder = async (gitDir: string): Promise<void> => {
    await rm(noteIn(gitDir), { force: true });
};

export const awaitsFolder = (gitDir: string): Promise<boolean> => pathExists(noteIn(gitDir));
