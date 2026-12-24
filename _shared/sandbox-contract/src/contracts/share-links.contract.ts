import { procedure } from "../protocol/route-meta.js";
import {
    ShareLinkCreateSchema,
    ShareLinkRemoveSchema,
    ShareLinkSchema,
    ShareLinkSettingsSchema,
    ShareLinksListSchema,
    ShareLinkUpdateSchema,
} from "../schemas/share-link.js";
import { OkSchema } from "../schemas/shared.js";

// Shared links: a file, folder or conversation copied, encrypted, to the platform, so its link opens while this sandbox
// is off, or kept by this sandbox itself and served from its own address. Separate from `public` (the outbox, whose files
// are served as they are).
export const shareLinksContract = {
    list: procedure
        .route({
            method: "GET",
            path: "/share-links",
            summary: "Shared links",
            description: "Every link this sandbox made, with who may open it, when it expires and how often it was opened, and whether a new one can be made now.",
        })
        // The agent's `share-links` command lists them on the agent token.
        .meta({ agent: true })
        .output(ShareLinksListSchema),
    create: procedure
        .route({
            method: "POST",
            path: "/share-links",
            summary: "Share as a link",
            description:
                "Copies a file, folder or conversation, encrypts it, and hands the copy to the platform, which cannot read it: the link opens while this sandbox is off. With `keptBy: sandbox` this sandbox keeps the copy and serves it itself.",
        })
        // The agent's `share-links` command on the agent token; what a program asks to publish goes through the owner's
        // guardrail for outward actions in the daemon first (share-links/share-links-gate.ts).
        .meta({ agent: true })
        .input(ShareLinkCreateSchema)
        .output(ShareLinkSchema),
    update: procedure
        .route({
            method: "POST",
            path: "/share-links/update",
            summary: "Update a shared link",
            description: "Takes the copy again from where it came from. Same link, newer contents.",
        })
        // As create: taking the copy again publishes what is there now, so it is gated the same way.
        .meta({ agent: true })
        .input(ShareLinkUpdateSchema)
        .output(ShareLinkSchema),
    settings: procedure
        .route({
            method: "POST",
            path: "/share-links/settings",
            summary: "Change who may open a link",
            description: "Changes the title, who may open it, when it expires, or whether its owner is emailed when it is opened. The link stays the same.",
        })
        .input(ShareLinkSettingsSchema)
        .output(ShareLinkSchema),
    remove: procedure
        .route({
            method: "POST",
            path: "/share-links/remove",
            summary: "Stop sharing a link",
            description: "Takes the link down and deletes its copy, so it stops opening for everyone.",
        })
        // Stopping a link withdraws, so an agent may stop one it made.
        .meta({ agent: true })
        .input(ShareLinkRemoveSchema)
        .output(OkSchema),
};
