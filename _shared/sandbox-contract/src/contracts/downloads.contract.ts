import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { DownloadsListSchema } from "../schemas/sends.js";
import { OkSchema } from "../schemas/shared.js";

// Everything that arrived in this sandbox (schemas/sends.ts): the workspace's `downloads/`, what the browser is still
// fetching, and the files contacts sent. The files themselves are the workspace's or a message's, opened as any other.
const downloads = procedure.meta({ panel: false, extension: false, control: "never" });

export const downloadsContract = {
    list: downloads
        .route({
            method: "GET",
            path: "/downloads",
            summary: "Files that arrived here",
            description: "Newest first: what the sandbox's browser downloaded, what you sent here from a computer or another sandbox, and what contacts sent you, cut to what you may read.",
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
};
