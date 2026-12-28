import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { SyncStatusSchema } from "../schemas/devices.js";
import { OkSchema } from "../schemas/shared.js";
import { SyncPairAnswerSchema, SyncPairRequestSchema } from "../schemas/short-codes.js";

// Desktop sync as the editor drives it. The sync agent's own side, its key, its reports and the change signal it holds
// open, is on the agent's credential and stays raw.
const syncPress = procedure.meta({ panel: false, control: "never" });

export const desktopSyncContract = {
    status: procedure
        .route({
            method: "GET",
            path: "/system/sync",
            summary: "Which computers hold this sandbox's files",
            description:
                "Whether any computer is enrolled, whether one holds the files rather than only mirroring the ports, and what each last reported of its own copy.",
        })
        .meta({ control: "never" })
        .output(SyncStatusSchema),
    // Below maintainer a pairing is capped to port-mirror, so a collaborator may mint a preview tunnel.
    pair: syncPress
        .route({
            method: "POST",
            path: "/system/sync/pair",
            inputStructure: "detailed",
            summary: "Mint a pairing for desktop sync",
            description:
                "A single-use token for one computer, and a short code that stands for it in the sync command, along with the folder chosen for it. Below Full access the pairing mirrors ports only, whatever was asked; the answer says which it is.",
        })
        .meta({ agent: "card", floor: "collaborator" })
        .input(
            z.object({
                query: z.object({ mode: z.enum(["sync", "mirror"]).optional().describe("`mirror` asks for the ports alone. Absent means the files too.") }),
                body: SyncPairRequestSchema.optional(),
            }),
        )
        .output(SyncPairAnswerSchema),
    // The owner revoking one machine is no door: it goes through the session middleware.
    revoke: syncPress
        .route({
            method: "DELETE",
            path: "/system/authorized-key/{machine}",
            summary: "Take the files back from one computer",
            description: "Its key stops working here. What it already copied stays on its disk.",
        })
        .input(z.object({ machine: z.string() }))
        .output(OkSchema),
};
