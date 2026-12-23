import { procedure } from "../protocol/route-meta.js";
import { NotesListSchema } from "../schemas/notes.js";

// One read. A note is a workspace file, so writing, keeping (a line of its header) and deleting one are the workspace's
// own routes, behind the workspace's own fences.
export const notesContract = {
    list: procedure
        .route({
            method: "GET",
            path: "/notes",
            summary: "Notes agents look up",
            description:
                "The notes agents read when they need one, by folder: how many conversations opened each, which ones did lately, and how much longer an unopened one stays before it is moved to the trash. Empty where no extension keeps notes.",
        })
        .output(NotesListSchema),
};
