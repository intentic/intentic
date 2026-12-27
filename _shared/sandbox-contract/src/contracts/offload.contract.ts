import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import {
    FleetAdviceInputSchema,
    FleetAdviceSchema,
    FleetFitSchema,
    OffloadFrameSchema,
    OffloadKindSchema,
    OffloadRecordSchema,
    OffloadRunSchema,
    OffloadTargetInputSchema,
    OffloadTargetSchema,
} from "../schemas/offload.js";
import { OkSchema } from "../schemas/shared.js";

// The in-sandbox `offload-run` command drives the first three on the agent token: the Bash hook and the check after
// landing put it in front of a heavy line whose kind the owner sends to a runner (settings `offload`). A control token
// never reaches them: they run code on another machine.
const offloadRoute = procedure.meta({ agent: true, control: "never" });

export const offloadContract = {
    target: offloadRoute
        .route({
            method: "GET",
            path: "/offload/runners/{runner}",
            summary: "Whether a runner can take a heavy command",
            description:
                "Answers whether the runner a kind of heavy work is sent to is connected and able to run it, before anything is copied to it. When it is not, the command runs in this sandbox and says why. Naming what the command needs (memory, a GPU) rules out a machine short of it; for \"auto\" it picks the machine with room that fits.",
        })
        .input(OffloadTargetInputSchema)
        .output(OffloadTargetSchema),
    run: offloadRoute
        .route({
            method: "POST",
            path: "/offload/runs",
            summary: "Run a heavy command on a runner",
            description:
                "Hands one command to a runner on one of your machines, together with a snapshot of the code as it stands, and streams its output back as it comes. It ends with the exit code, every file the command changed and any report it wrote.",
        })
        .meta({ stream: true })
        .input(OffloadRunSchema)
        .output(streamOf(OffloadFrameSchema)),
    cancel: offloadRoute
        .route({
            method: "POST",
            path: "/offload/runs/{runId}/cancel",
            summary: "Stop an offloaded command",
            description: "Stops a command running on a runner, with everything it started there.",
        })
        .input(z.object({ runId: z.string().min(1) }))
        .output(OkSchema),
    kinds: procedure
        .route({
            method: "GET",
            path: "/offload/kinds",
            summary: "Kinds of heavy work that can run elsewhere",
            description:
                "The kinds this sandbox sorts heavy commands into (tests, typechecks, verify…), each of which can be sent to a runner on one of your machines instead of running here.",
        })
        .output(z.object({ kinds: z.array(OffloadKindSchema) })),
    runs: procedure
        .route({
            method: "GET",
            path: "/offload/runs",
            summary: "Recent offloaded commands",
            description: "The heavy commands this sandbox sent to runners lately, newest first, with where they ran and how they ended.",
        })
        .output(z.object({ runs: z.array(OffloadRecordSchema) })),
    // Read by the composer while a new conversation is still a draft (settings `offload.sessions`); measuring a runner
    // asks it over its link, so a closed composer costs the fleet nothing.
    placement: procedure
        .route({
            method: "GET",
            path: "/offload/placement",
            summary: "Which machine a new session should start on",
            description:
                "How full this sandbox and each runner on your machines are right now, measured the same way on every one, and the runner a new session should start on instead of here when this machine is busy and another has room. Name the draft's provider and harness: a runner it could not sign in from is never suggested.",
        })
        .input(FleetAdviceInputSchema)
        .output(FleetAdviceSchema),
    // (2026-11-29) The two halves of `placement` (schemas/offload.ts adviceForSession): what every draft's composer shares,
    // and what only one draft decides. One read of the machines serves every composer open at once.
    fleet: procedure
        .route({
            method: "GET",
            path: "/offload/fleet",
            summary: "How full this sandbox and your other machines are",
            description:
                "How full this sandbox and each runner on your machines are right now, measured the same way on every one, and the runner a new session that could go anywhere should start on while this machine is busy and another has room. The same answer for every draft; whether one draft may leave this machine at all is GET /offload/fit.",
        })
        .output(FleetAdviceSchema),
    fit: procedure
        .route({
            method: "GET",
            path: "/offload/fit",
            summary: "Whether a new session could start on another machine",
            description:
                "Whether a draft with this provider and harness could start on a runner at all: its sign-in has to be one this sandbox can lend, the privacy shield must not keep it here, and an area limit must not be in the way. Names the runners that need an update before they can use that sign-in. Measures no machine, so it answers at once.",
        })
        .input(FleetAdviceInputSchema)
        .output(FleetFitSchema),
};
