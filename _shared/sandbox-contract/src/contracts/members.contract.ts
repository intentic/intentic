import { procedure } from "../protocol/route-meta.js";
import {
    AccessAskSchema,
    AccessRequestsSchema,
    MemberConflictSchema,
    MemberEmailSchema,
    MemberGrantInputSchema,
    MemberSelfSchema,
    MembersChangedSchema,
    MembersRosterSchema,
} from "../schemas/members.js";
import { OkSchema } from "../schemas/shared.js";

// The roster is for whoever runs people and access (Full access, or the People & access right) to read and change;
// giving up one's own grant is every tier's. Reading it is floored here as well as in its handler (members.routes.ts), so
// the editor knows before asking; what someone below Full access may change is the handler's (peopleChangeRefusal).
const roster = procedure.meta({ right: "people", panel: false, control: "never" });
const rosterRead = roster.meta({ floor: "maintainer" });
// What one's own grant allows, giving it up, and asking for more: every member's, a guest's included, from wherever they
// were refused.
const own = procedure.meta({ floor: "viewer", guest: true, control: "never" });

export const membersContract = {
    list: rosterRead
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/members",
            summary: "Who else may reach this sandbox, and what each may do",
            description:
                "The roster, with the owner beside it: each person's tier, the folders they are kept to, what their agents may use, and the revision their row is stored at.",
        })
        .output(MembersRosterSchema),
    // A grant naming the revision of a row that has moved since writes nothing.
    grant: roster
        .route({
            method: "POST",
            path: "/members",
            summary: "Give somebody access, or change what they have",
            description:
                "Writes one person's whole row and answers the roster after it. The tier sent must be the one the access makes. Their open connections close, so the next one is held to the new access; where it is a lower tier, so does what they no longer hold: a computer they paired for more, and their agents' running turns, named in the answer. Name the revision you read their row at, and a row changed since by somebody else is refused with how it now stands instead of being written over.",
        })
        .input(MemberGrantInputSchema)
        .output(MembersChangedSchema)
        .errors({ CONFLICT: { status: 409, message: "their access changed since it was read", data: MemberConflictSchema } }),
    revoke: roster
        .route({
            method: "DELETE",
            path: "/members",
            summary: "Take somebody's access back",
            description:
                "Removes the person from the roster, closes what they had open, cuts off the computers they paired, stops the turns running for them, and answers the roster after it with what was ended.",
        })
        .input(MemberEmailSchema)
        .output(MembersChangedSchema),
    self: own
        .meta({ area: "settings" })
        .route({
            method: "GET",
            path: "/members/self",
            summary: "What you may do here",
            description:
                "The caller's own access: their tier, whether their conversations run agents, where they may change files, the parts of the sandbox they run, and whether they have asked the owner for more.",
        })
        .output(MemberSelfSchema),
    leave: own
        .route({
            method: "DELETE",
            path: "/members/self",
            summary: "Give up your own access",
            description: "Removes the caller from the roster. The owner cannot leave; they retire the sandbox instead.",
        })
        .output(OkSchema),
    ask: own
        .route({
            method: "POST",
            path: "/members/requests",
            summary: "Ask the owner for more access",
            description:
                "Records what the caller was refused and where they were, for whoever runs people and access to answer. One open request per person: a later one replaces it. Answers the caller's own access, now saying when they asked.",
        })
        .input(AccessAskSchema)
        .output(MemberSelfSchema),
    requests: rosterRead
        .route({
            method: "GET",
            path: "/members/requests",
            summary: "Who is asking for more access",
            description: "Every open request, newest first, beside the roster a grant answers them on.",
        })
        .output(AccessRequestsSchema),
    dismissRequest: roster
        .route({
            method: "DELETE",
            path: "/members/requests",
            summary: "Dismiss a request for more access",
            description: "Closes one person's request without granting anything, and answers the ones still open.",
        })
        .input(MemberEmailSchema)
        .output(AccessRequestsSchema),
};
