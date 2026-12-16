import { procedure } from "../protocol/route-meta.js";
import {
    UndertakingClaimAnswerSchema,
    UndertakingClaimSchema,
    UndertakingHeldSchema,
    UndertakingReportSchema,
    UndertakingSettleSchema,
    UndertakingsQuerySchema,
    UndertakingsSchema,
} from "../schemas/undertakings.js";

// Long work a client started, held by the sandbox so a reload, another window or another computer finds it going
// (schemas/undertakings.ts). Every change is pushed as the `undertakings` runtime domain, so every window following one
// reads it again rather than asking on a timer. Reading takes a viewer, as every runtime read does; claiming one takes
// a collaborator, the least who starts work here. An extension's token reaches only the keys under `ext/<its id>/`.
// No guest, and no agent: a conversation's own work is its jobs.
const readRoute = procedure.meta({ floor: "viewer" });
const claimRoute = procedure.meta({ floor: "collaborator" });

export const undertakingsContract = {
    list: readRoute
        .route({
            method: "GET",
            path: "/undertakings",
            summary: "Long work clients started",
            description:
                "Every running record of work a client started here, and the ones settled in the last minutes, oldest first: what each is, how far its claimant says it got, and how it ended. Narrowed to a key and the keys below it with `under`. An extension's token reads only its own.",
        })
        .input(UndertakingsQuerySchema)
        .output(UndertakingsSchema),
    claim: claimRoute
        .route({
            method: "POST",
            path: "/undertakings/claim",
            summary: "Claim a key before starting long work",
            description:
                "Files work about to start under its key, atomically: while a claim of the key runs, a second one is refused, or joins it when it asks to, so two computers never both start the same thing. Answered with the claimant's lease, which keeps the record running for `leaseMs` at a time: report before it runs out, or the record is released as abandoned.",
        })
        .input(UndertakingClaimSchema)
        .output(UndertakingClaimAnswerSchema),
    report: claimRoute
        .route({
            method: "POST",
            path: "/undertakings/report",
            summary: "Say how far the work got",
            description:
                "Renews the claim's lease and, where given, replaces where the work is and appends the lines it printed. Refused once the claim no longer holds: settled, abandoned, or the key claimed again.",
        })
        .input(UndertakingReportSchema)
        .output(UndertakingHeldSchema),
    settle: claimRoute
        .route({
            method: "POST",
            path: "/undertakings/settle",
            summary: "Say how the work ended",
            description:
                "Ends the claim with its answer or its refusal, which every reader is told; the key may be claimed again at once. The settled record is kept for some minutes, so a window following it reads how it ended. While a request naming the record (x-intentic-undertaking) is served, and once its end settled it, the claimant's settle changes nothing and answers the record as it stands.",
        })
        .input(UndertakingSettleSchema)
        .output(UndertakingHeldSchema),
};
