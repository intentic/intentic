import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import {
    LiveCallIdSchema,
    LiveCallsSchema,
    LiveFrameSchema,
    LiveIceSchema,
    LiveInviteSchema,
    LiveJoinSchema,
    LiveSaySchema,
    LiveSeatedSchema,
    LiveSeatIdSchema,
    LiveStartSchema,
    S2sRefSchema,
} from "../schemas/s2s.js";
import { OkSchema } from "../schemas/shared.js";

// Voice and video calls with a contact (schemas/s2s-live.ts). A person's alone: no agent token, panel or control token rings
// anybody, answers or listens in. What the browsers say to each other never comes here, only what connects them.
const live = procedure.meta({ floor: "viewer", control: "never", panel: false, extension: false });
const inCall = z.object({ id: LiveCallIdSchema });

export const liveCallsContract = {
    list: live
        .route({
            method: "GET",
            path: "/s2s/live-calls",
            summary: "Calls ringing here or going on",
            description: "Those with a contact the reader may use. Kept in memory: a call is gone from here once it ends, leaving its line in the conversation.",
        })
        .output(LiveCallsSchema),
    ice: live
        .route({
            method: "GET",
            path: "/s2s/live-calls/ice",
            summary: "How a browser finds the others in a call",
            description: "STUN, and a relay where the platform has one. Naming a contact opens the way to its sandbox ahead of the call.",
        })
        .input(z.object({ contact: S2sRefSchema.optional() }))
        .output(LiveIceSchema),
    start: live
        .route({
            method: "POST",
            path: "/s2s/live-calls",
            summary: "Call one or more contacts",
            description: "Answers at once with the caller's seat and one for each contact, while they ring.",
        })
        .input(LiveStartSchema)
        .output(LiveSeatedSchema),
    invite: live
        .route({
            method: "POST",
            path: "/s2s/live-calls/{id}/invite",
            summary: "Ring more contacts into a call",
            description: "Only at the sandbox the call was started at.",
        })
        .input(LiveInviteSchema.extend({ id: LiveCallIdSchema }))
        .output(LiveSeatedSchema),
    join: live
        .route({
            method: "POST",
            path: "/s2s/live-calls/{id}/join",
            summary: "Answer a call, or join one going on",
            description: "Stops it ringing in every other window here.",
        })
        .input(LiveJoinSchema.extend({ id: LiveCallIdSchema }))
        .output(LiveSeatedSchema),
    decline: live
        .route({ method: "POST", path: "/s2s/live-calls/{id}/decline", summary: "Turn a ringing call away", description: "For everyone here: it stops ringing in every window." })
        .input(inCall)
        .output(OkSchema),
    signal: live
        .route({
            method: "POST",
            path: "/s2s/live-calls/{id}/signals",
            summary: "Pass on what connects two browsers",
            description: "Answers once the next sandbox has it. One that failed is sent again: the browser it is for reads each once.",
        })
        .input(LiveSaySchema.extend({ id: LiveCallIdSchema }))
        .output(OkSchema),
    leave: live
        .route({ method: "POST", path: "/s2s/live-calls/{id}/leave", summary: "Hang up", description: "The call ends once nobody is left to talk to." })
        .input(inCall.extend({ seat: LiveSeatIdSchema }))
        .output(OkSchema),
    watch: live
        .meta({ stream: true })
        .route({
            method: "GET",
            path: "/s2s/live-calls/{id}/watch",
            summary: "Follow a call from its seat",
            description: "The call as it stands, then each change and every signal for this seat. Open for as long as the browser is in the call: a seat whose stream stays closed is given up.",
        })
        .input(inCall.extend({ seat: LiveSeatIdSchema, after: z.coerce.number().int().nonnegative().default(0).describe("How many of the seat's signals were read before.") }))
        .output(streamOf(LiveFrameSchema)),
};
