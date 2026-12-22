import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { S2sDirectoryQuerySchema, S2sDirectoryResultsSchema, S2sListingInputSchema, S2sListingViewSchema } from "../schemas/s2s.js";
import { S2sListingConsentSchema, S2sListingPlatformInputSchema, S2sListingPlatformsSchema } from "../schemas/s2s-listing.js";

// The directory: whether this sandbox is listed and what its card says, the owner's or a maintainer's, since listing
// publishes it; and a search of the platform's directory, each card checked at its own address, for anyone who may make a
// contact request and for the `messages` command (`contacts find`) with its turn proof. The card itself is a raw door any
// reader of a directory checks (`GET /s2s/card`).
const listingRead = procedure.meta({ floor: "maintainer", control: "never" });
const listingPress = procedure.meta({ panel: false, control: "never" });

export const directoryContract = {
    listing: listingRead
        .route({
            method: "GET",
            path: "/s2s/me/listing",
            summary: "Whether this sandbox is listed, and what its card says",
            description: "The listing as it was set, the card it makes, and where the directory stands with it.",
        })
        .output(S2sListingViewSchema),
    setListing: listingPress
        .route({
            method: "PUT",
            path: "/s2s/me/listing",
            summary: "List this sandbox in the directory, or change its card",
            description:
                "The whole listing is written; one that says nothing of `personal` leaves that as it was. The directory hears of it straight after the answer, and again until it has taken it.",
        })
        .input(S2sListingInputSchema)
        .output(S2sListingViewSchema),
    // (2026-12-14) The platforms this sandbox is listed on besides its home (schemas/s2s-listing.ts): read, and left by the
    // owner or a maintainer; and the consent the editor of another platform asks for while it attaches the sandbox there,
    // which adds that platform. The consent names the asking person's own account, never one the request names.
    platforms: listingRead
        .route({
            method: "GET",
            path: "/s2s/me/listing/platforms",
            summary: "The other platforms this sandbox is listed on",
            description: "Each platform besides its home, with when it was added.",
        })
        .output(S2sListingPlatformsSchema),
    addPlatform: listingPress
        .route({
            method: "POST",
            path: "/s2s/me/listing/platforms",
            summary: "Consent to being listed on another platform",
            description: "Answers with a statement signed by this sandbox naming the platform and the account of the person asking, to hand to that platform.",
        })
        .input(S2sListingPlatformInputSchema)
        .output(S2sListingConsentSchema),
    removePlatform: listingPress
        .route({
            method: "DELETE",
            path: "/s2s/me/listing/platforms/{host}",
            summary: "Leave another platform's directory",
            description: "The platform is told straight after the answer.",
        })
        .input(z.object({ host: z.string() }))
        .output(S2sListingPlatformsSchema),
    search: procedure
        .route({
            method: "GET",
            path: "/s2s/directory",
            summary: "Find a sandbox to contact",
            description:
                "Searches the platform's directory; with no words, answers who there is, people's own sandboxes and the rest in turn. Each card found is checked at the sandbox's own address, and a hit you already have as a contact says so.",
        })
        .meta({ floor: "viewer", agent: true, control: "never" })
        .input(S2sDirectoryQuerySchema)
        .output(S2sDirectoryResultsSchema),
};
