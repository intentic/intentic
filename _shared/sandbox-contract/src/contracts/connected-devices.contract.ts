import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import {
    DeviceAgentFlowInputSchema,
    DeviceCommandInputSchema,
    DeviceCommandResultSchema,
    DeviceFlowLineSchema,
    DeviceSandboxFlowInputSchema,
    DevicesListSchema,
    DevicesReadSchema,
} from "../schemas/devices.js";

// THE COMPUTERS THIS SANDBOX CAN SEE, AND WHAT IT ASKS OF ONE (schemas/devices.ts): the list, a sandbox on one of them
// driven, and that computer's own agent. Part of the system contract (system.contract.ts spreads these in), beside the
// stacks and CI runners a computer holds, each in a module of its own.

// The box itself, as every system route: no control token reaches these whatever the floor.
const systemRoute = procedure.meta({ control: "never" });

export const connectedDeviceRoutes = {
    // On the contract, not a hand-written route beside it: this payload is what every "do it out there" button is
    // gated on, so its shape has to be fingerprinted like any other, or a daemon older than the app disagrees about
    // it silently and the buttons just stop being drawn.
    devices: systemRoute
        .route({
            method: "GET",
            path: "/system/devices",
            summary: "The machines you have connected",
            description:
                "Every computer this sandbox can see, whether it reached it through desktop sync or through a connected device, in one row per machine: what it says about itself, which sandboxes it holds, and what stopped it answering when nothing came back.",
        })
        .input(DevicesReadSchema.optional())
        .output(DevicesListSchema),
    // One stream for every op; the daemon adds no judgment, a refusal is the machine's own `error` line.
    manageDeviceSandbox: systemRoute
        .route({
            method: "POST",
            path: "/system/devices/{id}/sandboxes/{slug}",
            summary: "Drive a sandbox on one of your own devices",
            description:
                "Start, stop, restart, update, rebuild, roll back, reshape (its memory and CPU caps, privileged, GPU) or remove a sandbox running on a machine you own, relayed over the connection that machine holds open. The answer is a stream because the slowest of these takes minutes, and it is the same stream whichever you ask for. The daemon adds no opinion: the machine enforces its own permissions and a refusal arrives as the last line, in the machine's words, naming the switch to flip.",
        })
        .input(DeviceSandboxFlowInputSchema)
        .output(streamOf(DeviceFlowLineSchema)),
    // Closed set of actions; the daemon builds the command line, not the caller. One sentence is the whole answer.
    runDeviceCommand: systemRoute
        .route({
            method: "POST",
            path: "/system/devices/{id}/commands/{command}",
            summary: "Run one of your device's own CLI actions",
            description:
                "Performs a named action on a machine you own by running its own intentic-machine command there — turning that device's port mirroring off, say — over the connection it holds open. The set of actions is fixed and the command line is built here from the name, never sent by the caller. The machine enforces its own permissions and a refusal comes back as its own sentence, naming the switch to flip.",
        })
        .input(DeviceCommandInputSchema)
        .output(DeviceCommandResultSchema),
    // The stream usually ends without a frame; a bare stop means success, the device's version confirms it later.
    runDeviceAgentFlow: systemRoute
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/system/devices/{id}/agent/{op}",
            summary: "Update, restart, or clean up the links of the agent on one of your own devices",
            description:
                "Updates a machine you own to the current intentic-machine agent, restarts the loop it is running, or drops the links it holds to sandboxes that have stopped answering — over the connection that machine holds open. The answer is a stream of the run's own output — and it normally stops mid-run, because the agent's loop is what carries this connection: the work is detached from it first, so it finishes regardless, and the device's reported version is what confirms it. Takes the machine's \"Run commands\" permission, the same one a command typed there would.",
        })
        .input(DeviceAgentFlowInputSchema)
        .output(streamOf(DeviceFlowLineSchema)),
};
