import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import {
    EnvironmentApproveSchema,
    EnvironmentContentsSchema,
    EnvironmentDevSwapWhenIdleSchema,
    EnvironmentRebuildWhenIdleSchema,
    EnvironmentRemoveSchema,
    EnvironmentRuntimeDecisionSchema,
    EnvironmentSchema,
    NixCoverageSchema,
} from "../schemas/environment.js";
import { HardwareNeedsSchema } from "../schemas/hardware-needs.js";

// The sandbox's own image: the overlay an agent proposed and the owner approved, what is installed, and the rebuilds
// that wait for the agents. Every write answers the environment after it.
export const environmentContract = {
    view: procedure
        .route({
            method: "GET",
            path: "/environment",
            summary: "What this sandbox's image is built with",
            description:
                "The approved additions to the image, the proposal waiting for a yes, tools agents keep installing by hand, and any rebuild waiting for the agents to finish.",
        })
        .output(EnvironmentSchema),
    contents: procedure
        .route({
            method: "GET",
            path: "/environment/contents",
            summary: "What is installed in this sandbox",
            description:
                "Each tool with the version it reports itself. Versions are remembered between calls; send `refresh` to ask every tool again, for one installed a moment ago.",
        })
        .input(z.object({ refresh: z.string().optional().describe("Any value asks every tool for its version again.") }))
        .output(EnvironmentContentsSchema),
    // `environment retire --check`'s read; retiring is a need.
    nixCoverage: procedure
        .route({
            method: "GET",
            path: "/environment/nix-coverage",
            summary: "Which image steps the Nix profile already covers",
            description: "For each step added to the image, the commands it gives and whether the Nix profile gives them too, so the step can be retired.",
        })
        .meta({ agent: true })
        .output(NixCoverageSchema),
    // A person's yes to a build step the image runs as root: never an extension's to give.
    approve: procedure
        .route({
            method: "POST",
            path: "/environment/approve",
            summary: "Approve the proposed image steps",
            description:
                "Copies the proposal you reviewed into the approved steps, which the next rebuild builds. Name the hash you read: a proposal that changed since is refused, to be read again.",
        })
        .meta({ extension: false })
        .input(EnvironmentApproveSchema)
        .output(EnvironmentSchema),
    reject: procedure
        .route({
            method: "POST",
            path: "/environment/reject",
            summary: "Decline the proposed image steps",
            description: "Deletes the proposal. What was approved before stays as it is.",
        })
        .output(EnvironmentSchema),
    decideRuntimeInstall: procedure
        .route({
            method: "POST",
            path: "/environment/runtime-install",
            summary: "Decide on a tool agents keep installing by hand",
            description: "Adopts it into the image's proposal, dismisses it so it is not offered again, or restores one dismissed before.",
        })
        .input(EnvironmentRuntimeDecisionSchema)
        .output(EnvironmentSchema),
    remove: procedure
        .route({
            method: "POST",
            path: "/environment/remove",
            summary: "Take one tool out of the image",
            description:
                "Removes its approved step, its pending proposal, or both. An approved step leaves the running sandbox at the next rebuild, and a copy an agent's branch still carries does not bring it back.",
        })
        .input(EnvironmentRemoveSchema)
        .output(EnvironmentSchema),
    // `environment hardware`'s read, for an agent's shell, which the whole environment is not served to.
    hardware: procedure
        .meta({ agent: true })
        .route({
            method: "GET",
            path: "/environment/hardware",
            summary: "What hardware this environment needs",
            description: "What a computer must have to run it, and which of that this sandbox does not have where it runs now. Its needs are empty where nothing is asked for.",
        })
        .output(EnvironmentSchema.pick({ hardware: true })),
    // Withholds work from machines and builds nothing, so an agent that finds out what the environment needs may say so.
    setHardware: procedure
        .meta({ agent: true })
        .route({
            method: "PUT",
            path: "/environment/hardware",
            summary: "Say what hardware this environment needs",
            description:
                "Replaces what is said now: a GPU, the least memory a computer has in all, the processor type its programs are built for. A runner known to lack any of it is given no work by itself and is refused when named. An empty body asks for nothing in particular.",
        })
        .input(HardwareNeedsSchema)
        .output(EnvironmentSchema),
    rebuildWhenIdle: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/environment/rebuild-when-idle",
            summary: "Rebuild at a quiet moment",
            description:
                "Has the named computer rebuild this sandbox once no agent is working, nobody but whoever asked is using the editor, no terminal is busy and nothing is scheduled within minutes, or at once when that is so already. With `live`, the approved steps are applied to the running sandbox instead, when they can be.",
        })
        .input(EnvironmentRebuildWhenIdleSchema)
        .output(EnvironmentSchema),
    cancelRebuildWhenIdle: procedure
        .meta({ agent: "managed" })
        .route({
            method: "DELETE",
            path: "/environment/rebuild-when-idle",
            summary: "Stop waiting to rebuild",
            description: "Withdraws a rebuild that is still waiting, or clears one the computer refused. One that has started cannot be withdrawn.",
        })
        .output(EnvironmentSchema),
    devSwapWhenIdle: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/environment/dev-swap-when-idle",
            summary: "Restart into a build from source at a quiet moment",
            description:
                "For a rebuild from a checkout of Intentic: holds its restart until the moment POST /environment/rebuild-when-idle waits for, then lets it through. A computer that would not take the hold is said in the answer, not refused.",
        })
        .input(EnvironmentDevSwapWhenIdleSchema)
        .output(EnvironmentSchema),
    cancelDevSwapWhenIdle: procedure
        .meta({ agent: "managed" })
        .route({
            method: "DELETE",
            path: "/environment/dev-swap-when-idle",
            summary: "Stop waiting to restart into a build from source",
            description: "Stops waiting. The computer goes on holding the restart until it is let through or cancelled there.",
        })
        .output(EnvironmentSchema),
};
