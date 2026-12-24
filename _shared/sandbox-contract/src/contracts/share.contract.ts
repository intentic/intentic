import { procedure } from "../protocol/route-meta.js";
import {
    ShareCreateSchema,
    SharedConversationSchema,
    ShareListSchema,
    ShareRemoveSchema,
    ShareTurnListSchema,
    ShareTurnsInputSchema,
    ShareUpdateSchema,
} from "../schemas/share.js";
import { OkSchema } from "../schemas/shared.js";

// `turns` is the Share dialog's list to pick a part of a conversation from. The rest is a conversation shared from the
// sandbox's own address in the words of editors from before 1.470.0, which knew it as a page rather than a shared link:
// the sandbox answers each from its shared links (share-links.contract.ts, `keptBy: "sandbox"`), where a new caller asks.
export const shareContract = {
    turns: procedure
        .route({
            method: "GET",
            path: "/share/turns/{id}",
            summary: "A conversation's turns, to share some",
            description:
                "Every turn of a conversation on record, oldest first, each named by the row it opens with and headed by its prompt's first words. What a share's `turns` picks from.",
        })
        .input(ShareTurnsInputSchema)
        .output(ShareTurnListSchema),
    list: procedure
        .route({
            method: "GET",
            path: "/share",
            summary: "Conversations shared from this sandbox",
            description: "Every conversation shared from this sandbox's own address, with its link. Kept for older editors: `shareLinks.list` lists every shared link.",
        })
        .output(ShareListSchema),
    create: procedure
        .route({
            method: "POST",
            path: "/share",
            summary: "Share a conversation from this sandbox",
            description:
                "Shares a conversation from this sandbox's own address, open to anyone with the link and with no expiry. Kept for older editors: `shareLinks.create` does this and more.",
        })
        .input(ShareCreateSchema)
        .output(SharedConversationSchema),
    update: procedure
        .route({
            method: "POST",
            path: "/share/update",
            summary: "Refresh a shared conversation",
            description: "Takes the copy behind the link again from the conversation as it stands now. Same link, newer contents.",
        })
        .input(ShareUpdateSchema)
        .output(SharedConversationSchema),
    remove: procedure
        .route({
            method: "POST",
            path: "/share/remove",
            summary: "Stop sharing a conversation",
            description: "Deletes the copy, so the link stops opening.",
        })
        .input(ShareRemoveSchema)
        .output(OkSchema),
};
