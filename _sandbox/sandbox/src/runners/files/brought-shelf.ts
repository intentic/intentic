import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";

/* WHAT `bring` PUT ON THIS RUNNER'S SHELF, GIVEN BACK (2026-12-28). A reference brought over (bin/bring) is a copy of one
   the parent keeps, and one of them can take gigabytes, so an idle runner drops it with the rest of what the next turn
   makes again (reclaim/runner-reclaim.ts). Only entries the command marked as its own, in `refs/.brought/<name>`: a clone
   a turn made here is nobody's copy and stays. The mark's date is when it was last brought. */

// Both names are bin/bring's too, which runs on node's builtins alone and cannot import them.
const MARKS = ".brought";
const STAGING = ".bringing-";

/** Removes what was brought to this workspace's shelf `keepMs` ago or longer, and unpacking a killed command left behind;
 *  answers how many entries went. */
export const dropBrought = async (workspaceRoot: string, keepMs: number, now: number = Date.now()): Promise<number> => {
    const shelf = join(workspaceRoot, REFERENCE_DIR);
    const old = async (path: string): Promise<boolean> => {
        const seen = await stat(path).catch(undefinedIfMissing);
        return seen !== undefined && now - seen.mtimeMs >= keepMs;
    };
    const marks = (await readdir(join(shelf, MARKS)).catch(undefinedIfMissing)) ?? [];
    const left = ((await readdir(shelf).catch(undefinedIfMissing)) ?? []).filter((name) => name.startsWith(STAGING));
    let dropped = 0;
    for (const { entry, mark } of [...marks.map((name) => ({ entry: name, mark: join(MARKS, name) })), ...left.map((name) => ({ entry: name, mark: name }))]) {
        if (await old(join(shelf, mark))) {
            await rm(join(shelf, entry), { recursive: true, force: true });
            await rm(join(shelf, mark), { force: true });
            dropped += 1;
        }
    }
    return dropped;
};
