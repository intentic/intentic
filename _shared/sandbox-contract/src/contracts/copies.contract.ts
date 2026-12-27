import { procedure } from "../protocol/route-meta.js";
import {
    CopiesStateSchema,
    CopyChildrenInputSchema,
    CopyChildrenSchema,
    CopyJobInputSchema,
    CopyJobItemsInputSchema,
    CopyJobSchema,
    CopyOfferInputSchema,
    CopyOfferSchema,
    CopyPlanInputSchema,
    CopyPlanSchema,
    CopyRequestSchema,
    CopyRevokeInputSchema,
    CopyStartInputSchema,
} from "../schemas/sandbox-copies.js";
import { OkSchema } from "../schemas/shared.js";

// Copying from another of the owner's sandboxes (schemas/sandbox-copies.ts). Each call reads or moves the whole of a
// sandbox, credentials included, so all of them are a maintainer's own press: no token's, panel's or extension's.
const copyRoute = procedure.meta({ floor: "maintainer", control: "never", panel: false, extension: false });

export const copiesContract = {
    state: copyRoute
        .route({
            method: "GET",
            path: "/copies",
            summary: "What is being copied here from another sandbox",
            description: "The plan being looked at, if any, and the copies under way or ended, with where each of their items stands.",
        })
        .output(CopiesStateSchema),
    request: copyRoute
        .route({
            method: "POST",
            path: "/copies/request",
            summary: "Ask to copy from another sandbox",
            description:
                "Answers who this sandbox is, as one string to hand to `POST /copies/offer` of the sandbox to copy from. It lets nobody do anything by itself.",
        })
        .output(CopyRequestSchema),
    offer: copyRoute
        .route({
            method: "POST",
            path: "/copies/offer",
            summary: "Let another sandbox copy from this one",
            description:
                "Lets the one sandbox its request names read what this one has, for a while, and answers the string to hand back to it. Without `credentials` no sign-in, key or secret value leaves. Nothing of what is read can be changed here.",
        })
        .input(CopyOfferInputSchema)
        .output(CopyOfferSchema),
    revoke: copyRoute
        .route({
            method: "POST",
            path: "/copies/revoke",
            summary: "Stop another sandbox copying from this one",
            description: "Ends an offer before its time. A copy it started stops there with what it has so far.",
        })
        .input(CopyRevokeInputSchema)
        .output(OkSchema),
    plan: copyRoute
        .route({
            method: "POST",
            path: "/copies/plan",
            summary: "Read what another sandbox has, beside what is here",
            description:
                "Takes the other sandbox's offer, reads what it has and answers each item with whether it is here already, here and different, or new. Copies nothing.",
        })
        .input(CopyPlanInputSchema)
        .output(CopyPlanSchema),
    children: copyRoute
        .route({
            method: "POST",
            path: "/copies/children",
            summary: "What is inside one item of the plan",
            description: "The items inside an expandable one, a folder's own folders and files, so part of it can be picked.",
        })
        .input(CopyChildrenInputSchema)
        .output(CopyChildrenSchema),
    start: copyRoute
        .route({
            method: "POST",
            path: "/copies/start",
            summary: "Copy what was picked",
            description:
                "Starts copying the named items and answers at once with the job, which goes on with every window closed and picks up after a restart. What an item replaces is kept, to be put back with `POST /copies/undo`.",
        })
        .input(CopyStartInputSchema)
        .output(CopyJobSchema),
    retry: copyRoute
        .route({
            method: "POST",
            path: "/copies/retry",
            summary: "Copy again what did not make it",
            description: "Copies the named items of a job again, or every one that failed.",
        })
        .input(CopyJobItemsInputSchema)
        .output(CopyJobSchema),
    undo: copyRoute
        .route({
            method: "POST",
            path: "/copies/undo",
            summary: "Put back what a copy replaced",
            description:
                "Puts the named items of a job back as they were here before it, or every one that can be; an item that was new here is taken out again.",
        })
        .input(CopyJobItemsInputSchema)
        .output(CopyJobSchema),
    cancel: copyRoute
        .route({ method: "POST", path: "/copies/cancel", summary: "Stop a copy", description: "Stops a job. What is already in place stays." })
        .input(CopyJobInputSchema)
        .output(CopyJobSchema),
    dismiss: copyRoute
        .route({
            method: "DELETE",
            path: "/copies",
            summary: "Put away the plan and the copies that ended",
            description: "Forgets the plan being looked at and every job that ended. One under way goes on.",
        })
        .output(OkSchema),
};
