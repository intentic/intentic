import { join } from "node:path";
import type { NoteSummary } from "@intentic/sandbox-contract/schemas/notes";
import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../composition.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { type Chore, DAY_MS } from "../system/chore-clock.js";
import { noteInventory } from "./note-inventory.js";
import { syncNoteLedger } from "./note-uses.js";

/* THE NOTES NOBODY OPENED, MOVED TO THE TRASH ONCE A DAY (2026-12-23). A notes folder is written by agents and read by
   agents, so without this it only grows, and every note nobody needs is one more a search has to be told apart from the
   one somebody does. When a note is due is note-life.ts's; this only acts on it, in the declared folder alone, and says
   so in the activity feed. A removed note is in the workspace trash for a day, in the restore points after that, and in
   the repository's history where the folder is tracked. */

type Deps = Pick<Services, "workspace" | "files" | "capabilities" | "config" | "extensionSecretVault" | "activity" | "logger">;

const NAMED = 5;

const said = (removed: readonly NoteSummary[], keepDays: number): string => {
    const names = removed.slice(0, NAMED).map((note) => `"${note.title}"`);
    const rest = removed.length - names.length;
    const list = rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(", ");
    return `Moved ${removed.length === 1 ? "a note" : `${removed.length} notes`} to the trash that no conversation opened in ${keepDays} days of work: ${list}. Restore points still hold ${removed.length === 1 ? "it" : "them"}.`;
};

/** Moves every note that is due to the trash; answers their paths. */
export const removeUnopenedNotes = async (deps: Deps, now: number = Date.now()): Promise<string[]> => {
    const folders = await noteInventory(deps, now);
    const gone: string[] = [];
    for (const { notes, keepDays } of folders) {
        const removed: NoteSummary[] = [];
        for (const note of notes.filter(({ leaves }) => leaves === 0)) {
            try {
                await deps.files.trash.put(join(deps.workspace.root, note.path), note.path);
                removed.push(note);
            } catch (error) {
                deps.logger.warn({ path: note.path, error: errorMessage(error) }, "notes: an unopened note could not be moved to the trash; the next pass tries again");
            }
        }
        if (removed.length > 0) {
            gone.push(...removed.map(({ path }) => path));
            await deps.activity.append({
                direction: "system",
                type: "notes.unopened_removed",
                content: said(removed, keepDays),
                extra: { paths: removed.map(({ path }) => path) },
            });
        }
    }
    if (folders.length > 0) {
        const present = new Set(folders.flatMap(({ notes }) => notes.map(({ path }) => path)));
        for (const path of gone) {
            present.delete(path);
        }
        await syncNoteLedger(deps.config.historyRoot, present, now);
    }
    if (gone.length > 0) {
        publishRuntimeChange("notes");
    }
    return gone;
};

export const unopenedNotesChore = (deps: Deps): Chore => ({
    name: "unopened-notes",
    everyMs: DAY_MS,
    run: async () => void (await removeUnopenedNotes(deps)),
});
