import { procedure } from "../protocol/route-meta.js";
import { z } from "zod";
import { OrgPolicyStateSchema, OrgSectionSchema } from "../schemas/organisation.js";

// The organisation this sandbox belongs to, as the daemon enforces it. The
// platform hands the policy over the sandbox's own connect token; this is the editor's read of the copy that decides,
// so the hub hides and locks what the daemon will refuse rather than what the platform last said. A guest may read it:
// it names the organisation and which sections are held, nothing about anyone.
export const orgContract = {
    policy: procedure
        .route({
            method: "GET",
            path: "/org/policy",
            summary: "Which organisation manages this sandbox, and what it holds",
            description:
                "Unbound for a personal sandbox. For one an organisation manages: its policy as this sandbox enforces it, section by section, and when that edition arrived.",
        })
        .meta({ guest: true })
        .output(OrgPolicyStateSchema),
    ask: procedure
        .route({
            method: "POST",
            path: "/org/ask",
            summary: "Ask the organisation to open a section it holds",
            description:
                "Puts the request before the admins of the organisation that manages this sandbox, in the asker's name. Their answer arrives with the policy, which this answers as it then stands. Asking again for a section already asked for changes the reason given.",
        })
        // A person's own words to their organisation: no program and no extension asks in their place.
        .meta({ floor: "viewer", control: "never", panel: false, extension: false })
        .input(
            z.object({
                section: OrgSectionSchema,
                why: z.string().trim().max(280).optional().describe("What it is needed for, shown to the admins."),
            }),
        )
        .output(OrgPolicyStateSchema),
    join: procedure
        .route({
            method: "POST",
            path: "/org/join",
            summary: "Let the organisation's admins run this sandbox",
            description:
                "The owner's own word that this sandbox belongs to the organisation it was added to: from then on the organisation's admins open and run it as its owner does, and it stays the organisation's when its owner leaves.",
        })
        .meta({ floor: "owner", control: "never", panel: false, extension: false })
        .input(z.object({ orgId: z.string().min(1).max(64).describe("The organisation the owner was shown, so a sandbox moved meanwhile is not handed to another.") }))
        .output(OrgPolicyStateSchema),
};
