import { notesContract } from "@intentic/sandbox-contract/contracts/notes.contract";
import type { NoteOpen } from "@intentic/sandbox-contract/schemas/notes";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { listedTo, provenanceOf } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { sharedTitleOf } from "../conversations/seal/seal-family.js";
import { opt } from "../opt.js";
import { noteResults } from "../results/note-results.js";
import { fencedTo } from "../workspace/layout/workspace-fence.js";
import { workspaceReads } from "../workspace/workspace-reads.js";
import { noteInventory } from "./note-inventory.js";

// The notes list. A note is a workspace file, so a fenced caller is shown the notes inside their own folders, and a
// conversation they may not see is counted but not named.
export const createNotesRoutes = (services: Services) => {
    const i = implement(notesContract).$context<OrpcContext>();
    const { fenceFor } = workspaceReads(services);
    return {
        list: i.list.handler(async ({ context }) => {
            const readable = fencedTo<{ readonly path: string }>(await fenceFor(context), ({ path }) => path);
            const named = (open: NoteOpen): NoteOpen[] => {
                const entry = services.agents.entry(open.conversation);
                return entry === undefined || !listedTo(context.actor.reach, provenanceOf(entry)) ? [] : [{ ...open, ...opt("title", sharedTitleOf(entry)) }];
            };
            const [folders, resultsOf] = await Promise.all([noteInventory(services), noteResults(services)]);
            return {
                folders: folders.map((folder) => ({
                    ...folder,
                    notes: folder.notes.filter(readable).map((note) => ({ ...note, opens: note.opens.flatMap(named), ...opt("results", resultsOf(note.path)) })),
                })),
            };
        }),
    };
};
