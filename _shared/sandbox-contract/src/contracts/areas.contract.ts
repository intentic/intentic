import { procedure } from "../protocol/route-meta.js";
import { OkSchema } from "../schemas/shared.js";
import { SavedSchema } from "../schemas/revisions.js";
import { AreaConflictSchema, AreaIdParamSchema, AreasListSchema, AreaWriteSchema } from "../schemas/areas.js";

// Named parts of the workspace (AreaSchema), the unit a member's reach is granted in. Reading them is a member's own
// business — a fenced person is shown the name of the fence they are behind — but writing one changes who sees what,
// which is the one decision a revokable grant must not make, so the two writes below are owner-gated in-route the way
// the roster is.
export const areasContract = {
    list: procedure
        .route({
            method: "GET",
            path: "/areas",
            summary: "The named parts of the workspace",
            description:
                "Each area with the folders it admits. Access is granted in these rather than in folder lists per person, so widening what a team sees is one edit here instead of one edit per member.",
        })
        .meta({ guest: true })
        .output(AreasListSchema),
    // Upsert by id, re-saving the same id edits that area. CONFLICT when the area moved past the `revision` named.
    save: procedure
        .route({
            method: "POST",
            path: "/areas",
            summary: "Create or edit an area",
            description:
                "Writes the whole area; sending an id that exists edits it. Editing the folders of an area people already hold changes what those people see on their next request, which is why this is for whoever runs people and access, and why the file it writes is tracked and reviewable. Name the revision you read the area at, and an area changed since by somebody else is refused with how it now stands instead of being written over.",
        })
        .meta({ right: "people" })
        .input(AreaWriteSchema)
        .output(SavedSchema)
        .errors({ CONFLICT: { status: 409, message: "this area changed since it was read", data: AreaConflictSchema } }),
    // Refused while anyone still holds it: a member row pointing at an area that no longer exists would either fail
    // open (everything) or fail shut (nothing), and neither is a decision anybody made.
    remove: procedure
        .route({
            method: "DELETE",
            path: "/areas/{id}",
            summary: "Delete an area",
            description:
                "Removes the name and the folders behind it. Refused while a member still points at it, since nobody chose what such a row should then mean; move them onto another area first, or off areas entirely.",
        })
        .meta({ right: "people" })
        .input(AreaIdParamSchema)
        .output(OkSchema),
};
