import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { SandboxMoveAskSchema, SandboxMoveLineSchema, SandboxMovePlanAnswerSchema, SandboxMoveStartSchema } from "../schemas/device-move.js";

// (2026-12-09) MOVING A SANDBOX BETWEEN TWO OF YOUR COMPUTERS FROM THE EDITOR (schemas/device-move.ts): the plan the
// placement board and a sandbox's "Move to…" show before the press (`plan`), then the move itself (`start`). The CLI's `sandboxes move` reaches the same gate through its own route, behind
// the owner's card; here the person's own press is the consent.

// The box itself, as every system route: no control token reaches these whatever the floor.
const systemRoute = procedure.meta({ control: "never" });

export const sandboxMovesContract = {
    plan: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-moves/plan",
            summary: "What moving a sandbox to another of your computers would take",
            description:
                "Reads, without stopping anything, what carrying a sandbox to another of your computers would copy and whether the two can do it: its size, whether it copies while still running, whether the target still keeps a copy from an earlier move, and an estimate of how long it is offline. A move that cannot happen answers why, in the same words `sandboxes move` refuses with, and which computer's switch or update fixes it.",
        })
        .input(SandboxMoveAskSchema)
        .output(SandboxMovePlanAnswerSchema),
    start: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-moves",
            summary: "Move a sandbox to another of your computers",
            description:
                "Carries a sandbox, whole, to another of your computers: its workspace, history, Docker data, keys and settings, over a channel encrypted end to end between the two. Your press is the consent, so no card is raised. The answer streams each side's progress and ends in its outcome; a failure leaves it where it was, and the old computer keeps a stopped copy for 7 days. Moving the sandbox answering this call ends the stream at the handover, and the sandbox comes back on the other computer.",
        })
        .input(SandboxMoveStartSchema)
        .output(streamOf(SandboxMoveLineSchema)),
};
