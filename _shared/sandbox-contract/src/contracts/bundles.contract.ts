import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { BundleExportsSchema, BundleStartedSchema, BundleTicketSchema } from "../schemas/environment.js";
import { OkSchema } from "../schemas/shared.js";

// Environment exports (the sandbox's two volumes packed for a move). An export can carry every vault (the owner's choice),
// and its ticket is the download's credential: never a panel's. The writes name their export in the query string, so each
// takes the detailed input shape; the download itself is a byte stream and stays a raw route (`GET /bundles/download`).
const bundleRoute = procedure.meta({ control: "never" });
const NamedExportSchema = z.object({ query: z.object({ name: z.string().describe("The export's file name, as the list gives it.") }) });

export const bundlesContract = {
    list: bundleRoute
        .route({
            method: "GET",
            path: "/bundles",
            summary: "Exports of this sandbox",
            description: "Each export kept on this sandbox's disk, with its size, whether it is still being packed, and whether it carries secrets.",
        })
        .meta({ floor: "maintainer" })
        .output(BundleExportsSchema),
    start: bundleRoute
        .route({
            method: "POST",
            path: "/bundles",
            inputStructure: "detailed",
            summary: "Pack this sandbox into an export",
            description:
                "Starts packing the workspace and its history, and answers the name the finished export will have. One export is packed at a time. Without `secrets=1` it leaves the credentials out, so it can be handed to somebody else.",
        })
        .meta({ panel: false })
        .input(z.object({ query: z.object({ secrets: z.string().optional().describe("`1` packs the credentials too.") }) }))
        .output(BundleStartedSchema),
    remove: bundleRoute
        .route({
            method: "DELETE",
            path: "/bundles",
            inputStructure: "detailed",
            summary: "Delete an export",
            description: "Removes one export from this sandbox's disk. Copies already downloaded are untouched.",
        })
        .input(NamedExportSchema)
        .output(OkSchema),
    ticket: bundleRoute
        .route({
            method: "POST",
            path: "/bundles/ticket",
            inputStructure: "detailed",
            summary: "Get a ticket to download an export",
            description: "A short-lived ticket for one finished export, sent as `ticket` to `GET /bundles/download`, since a browser's download carries no sign-in of its own.",
        })
        .meta({ panel: false })
        .input(NamedExportSchema)
        .output(BundleTicketSchema),
};
