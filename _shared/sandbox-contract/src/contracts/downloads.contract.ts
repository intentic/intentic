import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import {
    FileDownloadSchema,
    FiledDownloadSchema,
    FilingChangeSchema,
    FilingFolderChangeSchema,
    FilingMovedSchema,
    FilingSchema,
    NewFolderSchema,
    NewFoldersSchema,
} from "../schemas/filing.js";
import { DownloadsListSchema } from "../schemas/sends.js";
import { OkSchema } from "../schemas/shared.js";

// Everything that arrived in this sandbox (schemas/sends.ts): the workspace's `downloads/`, what was filed out of it into the
// folder it belongs in (schemas/filing.ts), what the browser is still fetching, and the files contacts sent. The files
// themselves are the workspace's or a message's, opened as any other.
const downloads = procedure.meta({ panel: false, extension: false, control: "never" });

export const downloadsContract = {
    list: downloads
        .meta({ agent: true })
        .route({
            method: "GET",
            path: "/downloads",
            summary: "Files that arrived here",
            description: "Newest first: what the sandbox's browser downloaded, what you sent here from a computer or another sandbox, and what contacts sent you, each with where it came from and where it is now, cut to what you may read.",
        })
        .output(DownloadsListSchema),
    stop: downloads
        .meta({ floor: "writer" })
        .route({
            method: "DELETE",
            path: "/downloads/{id}",
            summary: "Stop a download, or clear a failed one",
            description: "A finished file is the workspace's own: it is deleted there.",
        })
        .input(z.object({ id: z.string().min(1).max(200) }))
        .output(OkSchema),
    file: downloads
        .meta({ floor: "writer", agent: "managed" })
        .route({
            method: "POST",
            path: "/downloads/file",
            summary: "Move a downloaded file to a folder",
            description:
                "Moves a file that arrived here to a folder of the workspace, or back to `downloads`, and remembers it: the next file of that kind from the same site goes there by itself while filing is on.",
        })
        .input(FileDownloadSchema)
        .output(FiledDownloadSchema),
    restore: downloads
        .meta({ floor: "writer" })
        .route({
            method: "POST",
            path: "/downloads/restore",
            summary: "Undo automatic reformatting in the file's current folder",
        })
        .input(z.object({ path: z.string().min(1).max(4096) }))
        .output(FiledDownloadSchema),
    filing: downloads
        .meta({ agent: true })
        .route({
            method: "GET",
            path: "/downloads/filing",
            summary: "How downloads are filed",
            description:
                "Whether files that arrive go to the folder they belong in, the folders they can go to with what each is for, and what was learned from files you moved.",
        })
        .output(FilingSchema),
    setFiling: downloads
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/downloads/filing",
            summary: "File downloads where they belong, or stop",
            description: "While it is on, a file this sandbox's own decision model is sure about goes straight to its folder. Files already here are not moved.",
        })
        .input(FilingChangeSchema)
        .output(FilingSchema),
    setFolder: downloads
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/downloads/filing/folder",
            summary: "Say what a folder is for",
            description: "One line about a folder of the workspace. Filing decides by it, and the project outline agents get says it too.",
        })
        .input(FilingFolderChangeSchema)
        .output(FilingSchema),
    forgetRule: downloads
        .route({
            method: "DELETE",
            path: "/downloads/filing/rules/{id}",
            summary: "Forget where a site's files go",
        })
        .input(z.object({ id: z.string().min(1).max(100) }))
        .output(FilingSchema),
    tryFiling: downloads
        .route({
            method: "POST",
            path: "/downloads/filing/try",
            summary: "Try filing on the files already here",
            description: "Judges the newest files in `downloads` and moves none: each gets the folder it would go to as a suggestion. Answers at once; `downloads.filing` says how far it is.",
        })
        .output(FilingSchema),
    fileSuggested: downloads
        .meta({ floor: "writer" })
        .route({
            method: "POST",
            path: "/downloads/filing/move-suggested",
            summary: "Move every file filing is sure about",
            description: "The files in `downloads` whose suggested folder the model was sure of, moved there together.",
        })
        .output(FilingMovedSchema),
    writeLines: downloads
        .route({
            method: "POST",
            path: "/downloads/filing/lines",
            summary: "Write what each folder is for",
            description: "The model on the folder job writes a line for each folder that has none, from its name and the names of a few files in it. Those names go to that model's provider.",
        })
        .output(FilingSchema),
    suggestFolders: downloads
        .route({
            method: "POST",
            path: "/downloads/filing/new-folders",
            summary: "Suggest folders for what has none",
            description: "The model on the folder job groups the files in `downloads` that belong in no folder yet, from their names and sites, which go to that model's provider. Makes nothing.",
        })
        .output(NewFoldersSchema),
    makeFolder: downloads
        .meta({ floor: "writer" })
        .route({
            method: "POST",
            path: "/downloads/filing/new-folder",
            summary: "Make a folder and move files into it",
        })
        .input(NewFolderSchema)
        .output(FilingMovedSchema),
};
