import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";
import {
    AccessProfileConflictSchema,
    AccessProfileHoldSchema,
    AccessProfileIdParamSchema,
    AccessProfileSavedSchema,
    AccessProfilesListSchema,
    AccessProfileWriteSchema,
} from "../schemas/access-profiles.js";

// Access profiles (AccessProfileSchema): the hard half of access, named so people, services and role cards can share one.
// Reading them is a maintainer's business, who points services at them; writing one changes what everybody holding it
// may do, so the writes are for whoever runs people and access, as the roster's are.
export const accessProfilesContract = {
    list: procedure
        .route({
            method: "GET",
            path: "/access/profiles",
            summary: "The access profiles",
            description:
                "Every access profile this sandbox grants, its own and its organisation's: the folders, connections, secrets, AI accounts and tools each lets its holders reach, and who holds it.",
        })
        .meta({ floor: "maintainer", right: "people" })
        .output(AccessProfilesListSchema),
    // Upsert by id, re-saving the same id edits that profile. CONFLICT when it moved past the `revision` named.
    save: procedure
        .route({
            method: "POST",
            path: "/access/profiles",
            summary: "Create or edit an access profile",
            description:
                "Writes the whole profile; sending an id that exists edits it. Everybody holding it changes with it, and their open connections are closed, as a re-grade does. Answers with each person holding it and the tier they now have. Name the revision you read it at, and a profile changed since by somebody else is refused with how it now stands.",
        })
        .meta({ right: "people" })
        .input(AccessProfileWriteSchema)
        .output(AccessProfileSavedSchema)
        .errors({ CONFLICT: { status: 409, message: "this shared access changed since it was read", data: AccessProfileConflictSchema } }),
    // Added 2026-12-27: a move was two whole-profile saves before, made from the editor's copies of both.
    hold: procedure
        .route({
            method: "POST",
            path: "/access/profiles/hold",
            summary: "Hold a role card to an access profile",
            description:
                "Holds the card to that one of the sandbox's own profiles and takes it off the others, or off all of them when none is named, in one write. A profile an organisation holds the card to stays.",
        })
        .meta({ right: "people" })
        .input(AccessProfileHoldSchema)
        .output(OkSchema),
    // Refused while anyone holds it: a row or a service pointing at a profile that no longer exists reaches nothing,
    // which nobody chose.
    remove: procedure
        .route({
            method: "DELETE",
            path: "/access/profiles/{id}",
            summary: "Delete an access profile",
            description:
                "Removes the profile. Refused while a person or a service still holds it; move them onto another profile, or onto answers of their own, first.",
        })
        .meta({ right: "people" })
        .input(AccessProfileIdParamSchema)
        .output(OkSchema),
};
