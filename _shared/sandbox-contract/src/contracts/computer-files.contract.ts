import { procedure } from "../protocol/route-meta.js";
import {
    ComputerFileInputSchema,
    ComputerFileTicketSchema,
    ComputerFolderInputSchema,
    ComputerSearchInputSchema,
    FolderListingSchema,
    FoundFilesSchema,
} from "../schemas/computer-files.js";

// The files of a connected computer, looked through by a person (schemas/computer-files.ts). Full access only, reads
// included, as every other act on the owner's computers is, and never a program's: an agent has the computer's own file
// tools, which its turn's mounts and the owner's rules weigh.
const files = procedure.meta({ floor: "maintainer", panel: false, extension: false, control: "never" });

export const computerFilesContract = {
    list: files
        .route({
            method: "GET",
            path: "/computer-files",
            summary: "A folder on a connected computer",
            description:
                "What the folder holds, the way down to it, and the folders the computer allows. Refused outside those folders and in the places the computer protects.",
        })
        .input(ComputerFolderInputSchema)
        .output(FolderListingSchema),
    search: files
        .route({
            method: "GET",
            path: "/computer-files/search",
            summary: "Find a file by name on a connected computer",
            description:
                "Every word must be in the name, whatever its case. The computer looks for about ten seconds, through the folders it allows, and says when it stopped before the end.",
        })
        .input(ComputerSearchInputSchema)
        .output(FoundFilesSchema),
    ticket: files
        .route({
            method: "POST",
            path: "/computer-files/ticket",
            summary: "Open a file on a connected computer",
            description:
                "A pass for GET /computer-files/raw, which answers the file's bytes. It names this one file, and the computer is asked again each time it is used. Recorded in the audit log.",
        })
        .input(ComputerFileInputSchema)
        .output(ComputerFileTicketSchema),
};
