import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { LinkTaskStatusSchema } from "../schemas/links.js";
import {
    S2sContactAcceptInputSchema,
    S2sContactAddSchema,
    S2sContactChangeSchema,
    S2sContactSchema,
    S2sContactsListSchema,
    S2sContactTaskDecisionSchema,
    S2sContactTaskSchema,
    S2sContactTasksSchema,
    S2sPairedSchema,
    S2sPairingAnswerSchema,
    S2sPairingRequestSchema,
    S2sTrustKeySchema,
} from "../schemas/s2s.js";
import { OkSchema } from "../schemas/shared.js";

// Contacts: a sandbox-scoped one is the owner's or a maintainer's to make, accept, re-grant and block. A person-scoped
// one is that person's own (a viewer's too), so listing, pairing back, removing and trusting a new key floor at the
// viewer and the handler holds a person to their own. The `messages` command lists the contacts with its turn proof: the
// handler cuts them to the contacts that turn may use, as it cuts a person's to their own. Every write answers the contact
// after it.
const contactPress = procedure.meta({ panel: false, control: "never" });
const ownContactPress = contactPress.meta({ floor: "viewer" });
const ContactIdSchema = z.object({ id: z.string() });
const ContactTaskIdSchema = ContactIdSchema.extend({ request: z.string().describe("The asking side's own id for the task.") });

export const contactsContract = {
    list: procedure
        .route({
            method: "GET",
            path: "/s2s/contacts",
            summary: "The sandboxes this one knows",
            description: "Each contact you may use, newest change first, with where the introduction stands and what each side lets the other do.",
        })
        .meta({ floor: "viewer", agent: true, control: "never" })
        .output(S2sContactsListSchema),
    toConnect: ownContactPress
        .route({
            method: "GET",
            path: "/s2s/contacts/to-connect",
            summary: "Sandboxes your assistant made that still need pairing",
            description: "The sandbox ids waiting for your pairing, newest first, for up to seven days.",
        })
        .output(z.object({ sandboxes: z.array(z.string()) })),
    add: contactPress
        .route({
            method: "POST",
            path: "/s2s/contacts",
            summary: "Ask a sandbox to be a contact",
            description: "Resolves the address, pins the key it answers with, and sends a request its people accept or decline.",
        })
        .input(S2sContactAddSchema)
        .output(S2sContactSchema),
    change: contactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}",
            summary: "Rename a contact, or change what it may do here",
            description: "Only what is named changes.",
        })
        .input(S2sContactChangeSchema.extend(ContactIdSchema.shape))
        .output(S2sContactSchema),
    remove: ownContactPress
        .route({
            method: "DELETE",
            path: "/s2s/contacts/{id}",
            summary: "Remove a contact",
            description: "Its access here ends at once, and it is told.",
        })
        .input(ContactIdSchema)
        .output(OkSchema),
    accept: contactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}/accept",
            summary: "Accept a contact request",
            description: "With what it may do here; nothing named means messages alone.",
        })
        .input(S2sContactAcceptInputSchema.extend(ContactIdSchema.shape))
        .output(S2sContactSchema),
    block: contactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}/block",
            summary: "Block a contact",
            description: "Nothing it sends is taken any more. It stays listed, so it cannot ask again as if new.",
        })
        .input(ContactIdSchema)
        .output(S2sContactSchema),
    trustKey: ownContactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}/trust-key",
            summary: "Trust a contact's new key",
            description: "For a contact whose key changed without the old one vouching for it. Names the fingerprint you compared, and pins that one alone.",
        })
        .input(S2sTrustKeySchema.extend(ContactIdSchema.shape))
        .output(S2sContactSchema),
    // A signed-in person pairing two sandboxes they are in: the editor carries each side's document to the other, `pair` on
    // the sandbox being paired with and `paired` back on the first.
    pair: ownContactPress
        .route({
            method: "POST",
            path: "/s2s/pairings",
            summary: "Pair with a sandbox you are also in",
            description: "Takes the other sandbox's document and files it as a contact here, with no request to accept. The answer goes back to the other sandbox.",
        })
        .input(S2sPairingRequestSchema)
        .output(S2sPairingAnswerSchema),
    paired: ownContactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/paired",
            summary: "Finish a pairing",
            description: "Takes the other sandbox's answer and files it as a contact here.",
        })
        .input(S2sPairedSchema)
        .output(S2sContactSchema),
    // The tasks contacts handed this sandbox (cut to the contacts the reader may use), and the owner's or a maintainer's
    // Allow or Decline for one that waits on them: what a link's task waiting on Access was.
    tasks: procedure
        .route({
            method: "GET",
            path: "/s2s/tasks",
            summary: "The tasks contacts handed this sandbox",
            description: "Those waiting for an answer first, then the newest, each with the conversation it opened here.",
        })
        .meta({ control: "never" })
        .output(S2sContactTasksSchema),
    decideTask: contactPress
        .route({
            method: "POST",
            path: "/s2s/contacts/{id}/tasks/{request}",
            summary: "Allow or decline a contact's task",
            description: "Allowed, its conversation starts now. Declined, nothing of it runs and the contact is told.",
        })
        .input(S2sContactTaskDecisionSchema.extend(ContactTaskIdSchema.shape))
        .output(S2sContactTaskSchema),
    // A task this sandbox handed a contact, its live status asked of that contact (`task.watch`), for whoever may use the
    // contact (the handler holds a person to their own, as the contacts' list does).
    watchTask: procedure
        .route({
            method: "GET",
            path: "/s2s/contacts/{id}/tasks/{request}/watch",
            summary: "How a task handed to a contact is going",
            description: "Asked of the contact as you call. Name the version you last read, and the answer is held until the status has moved past it or the wait runs out.",
        })
        .meta({ floor: "viewer", control: "never" })
        .input(
            ContactTaskIdSchema.extend({
                after: z.coerce.number<number>().int().nonnegative().optional().describe("The status version last read."),
                wait: z.coerce.number<number>().int().nonnegative().optional().describe("How many seconds the answer may be held; at most 25."),
            }),
        )
        .output(LinkTaskStatusSchema),
};
