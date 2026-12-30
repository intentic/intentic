import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

// WHERE A SUBMODULE WAS PUT, noted in its own git dir by whoever put it there (conversations/worktrees/lifecycle/
// submodules.ts). A submodule standing anywhere else was moved by the conversation, and its pointer is the conversation's
// edit. One still standing there moved nothing, even where the branch has since been told to record another commit: taken
// for an edit, a capture would write the old commit back over the main line's new one.

const PLACED_FILE = "intentic-placed";

const noted = async (dir: string, file: string): Promise<string | undefined> => {
    // a `.git` that is a pointer file has nothing below it, and no submodule is put there with one.
    const commit = (await readFile(join(dir, ".git", file), "utf8").catch((error: NodeJS.ErrnoException) => (error.code === "ENOTDIR" ? undefined : undefinedIfMissing(error))))?.trim();
    return commit === "" ? undefined : commit;
};

/** The commit the submodule at `dir` was put at; undefined for one a turn or a person made. */
export const placedCommit = (dir: string): Promise<string | undefined> => noted(dir, PLACED_FILE);

export const notePlaced = async (dir: string, commit: string): Promise<void> => {
    await writeFile(join(dir, ".git", PLACED_FILE), `${commit}\n`);
};

// The state of it (submodule-state.ts) this machine and the conversation's other one last had in common. In the checkout, so
// it is forgotten with what it speaks of.
const TOLD_FILE = "intentic-told";

/** The state of the submodule at `dir` last sent to another machine or taken from one; undefined where neither ever was. */
export const toldState = (dir: string): Promise<string | undefined> => noted(dir, TOLD_FILE);

export const noteTold = async (dir: string, state: string): Promise<void> => {
    await writeFile(join(dir, ".git", TOLD_FILE), `${state}\n`);
};
